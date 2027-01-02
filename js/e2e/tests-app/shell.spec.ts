/**
 * The products in the shell (M10 spec §2.4, §2.5, §8.2), on the e2e plugin's two products (tests/e2e_products.py):
 * Alice tries the sample company from Admin → Products, which adds both; its pages are in the sidebar (on a phone, the
 * bar at the bottom), the header's switcher goes to the board, whose page is the plugin's own
 * element; a member sees neither Products, Advanced nor the page for the workspace's administrators, which is the
 * not-found page at its address. The sample company is the installation's one: the browser that comes second opens it
 * instead.
 *
 * A plugin product added later (§1.4 item 11): in a new organization, Admin → Products → Desks runs its wizard, whose
 * rows become desks; its home is the generic timeline (on a phone, the calendar) and "Book a desk" the generic list,
 * each showing the desks and a booking, neither with the workspace page's switch of views.
 */
import type { Locator, Page } from '@playwright/test';
import { invite, PEOPLE, person, readSeed, signedIn } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, leaveOrganization, productWorkspace, startOfDay, todayIn } from './products';
import { personMenu, signIn } from './session';
import { textsOf } from './texts';
import { treeRows } from './timeline';

const t = textsOf('en');

/** The sidebar, or on a phone the bar at the bottom: both are the "Navigation". */
const pages = (page: Page) => page.getByRole('navigation', { name: t('app.nav.label') });

async function openSample(page: Page): Promise<string> {
  await page.goto(`/o/${readSeed().organization}/admin/products`);
  const panel = page.getByRole('region', { name: t('app.sample.title') });
  const tryIt = panel.getByRole('button', { name: t('app.sample.try') });
  const open = panel.getByRole('link', { name: t('app.sample.open') });
  await expect(tryIt.or(open)).toBeVisible();
  const made = await tryIt.isVisible();
  await (made ? tryIt : open).click();
  // Made now, it opens on Resource planning's Schedule. Opened again, the landing opens a product: the one used last,
  // else the first of the list (Equipment & rooms, then Leave).
  const landed = made ? /\/o\/[^/]+\/planning$/ : /\/o\/[^/]+\/(p\/shelf\.(board|desk)|equipment|leave|planning)$/;
  await expect(page).toHaveURL(landed, { timeout: 30_000 });
  return decodeURIComponent(new URL(page.url()).pathname.split('/')[2] ?? '');
}

test('the sample company’s products: their pages, the switcher, an element page and a member’s view', async ({
  page,
  browser,
}) => {
  await signIn(page, PEOPLE.alice, t);
  const sample = await openSample(page);
  const narrow = (page.viewportSize()?.width ?? 1400) < 600;
  await page.goto(`/o/${sample}/p/shelf.desk`);

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Desks');
  const nav = pages(page);
  for (const name of ['Desks', 'Book a desk', 'Keep the desks']) {
    await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
  }
  if (!narrow) {
    for (const name of [t('app.nav.products'), t('app.nav.advanced'), t('app.nav.organizationAdmin')]) {
      await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
    }
  }
  await nav.getByRole('link', { name: 'Book a desk', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/o/${sample}/p/shelf\\.desk/book$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Book a desk');

  // The board, through the product switcher in the header: the plugin's own element draws its page.
  const switcher = t('app.nav.switchProduct', { product: 'Desks' });
  await page.getByRole('banner').getByRole('button', { name: switcher }).click();
  await page.getByRole('menu', { name: switcher }).getByRole('menuitem', { name: 'Board', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/o/${sample}/p/shelf\\.board$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Board');
  await expect(page.getByText('The board, drawn by the plugin.')).toBeVisible();

  // A tablet held upright: the header keeps one line, and says where the person is.
  if (!narrow) {
    const wide = page.viewportSize();
    const header = page.getByRole('banner');
    for (const width of [600, 768, 900]) {
      await page.setViewportSize({ width, height: 800 });
      for (const name of ['Sample company', 'Board']) {
        const shown = header.getByText(name, { exact: true });
        await expect(shown).toBeVisible();
        const cut = await shown.evaluate((label) => label.scrollWidth > label.clientWidth);
        expect(cut, `${name} at ${width} px`).toBe(false);
      }
      expect((await header.boundingBox())?.height, `at ${width} px`).toBe(57);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `at ${width} px`).toBe(width);
    }
    if (wide) await page.setViewportSize(wide);
  }

  // The product's workspace address goes to its page; the organization's page to the product used last.
  await page.goto(`/o/${sample}`);
  await expect(page).toHaveURL(new RegExp(`/o/${sample}/p/shelf\\.board$`));

  // A member: the pages everyone with the product has, and nothing of the admins'.
  const alice = await signedIn(PEOPLE.alice);
  const { project, retry } = test.info();
  const member = person(`Yuki${project.name.replace(/[^a-z]/gi, '')}${retry + 1}`);
  const memberId = await invite(alice, sample, member);
  // A member of the desks' workspace: the product's pages are theirs to see (its own roles come with B–E's products).
  const products = await alice.app<{ id: string; workspace_id: string | null }[]>(
    'GET',
    '/products',
    undefined,
    sample,
  );
  const desks = products.find((item) => item.id === 'shelf.desk')?.workspace_id;
  if (!desks) throw new Error('the sample company has no desks');
  const roles = await alice.library<{ id: string; preset: string | null }[]>(
    'POST',
    '/roles/presets',
    undefined,
    sample,
  );
  const role = roles.find((item) => item.preset === 'member');
  if (!role) throw new Error('no member preset');
  await alice.library(
    'POST',
    '/role-assignments',
    { role_id: role.id, principal: { kind: 'user', id: memberId }, workspace_id: desks },
    sample,
  );
  const context = await browser.newContext({ locale: 'en-US', viewport: page.viewportSize() ?? undefined });
  const theirs = await context.newPage();
  await signIn(theirs, member, t);
  await theirs.goto(`/o/${sample}/p/shelf.desk`);
  await expect(theirs.getByRole('heading', { level: 1 })).toHaveText('Desks');
  const their = pages(theirs);
  await expect(their.getByRole('link', { name: 'Book a desk', exact: true })).toBeVisible();
  await expect(their.getByRole('link', { name: 'Keep the desks', exact: true })).toHaveCount(0);
  await expect(their.getByRole('link', { name: t('app.nav.advanced'), exact: true })).toHaveCount(0);
  await expect(their.getByRole('link', { name: t('app.nav.products'), exact: true })).toHaveCount(0);
  await theirs.goto(`/o/${sample}/p/shelf.desk/keep`);
  await expect(theirs.getByRole('heading', { level: 1 })).toHaveText(t('app.notFound.title'));
  await context.close();
});

test('a plugin product added from Admin → Products through its wizard: its generic timeline and list, with data', async ({
  page,
}, info) => {
  test.slow();
  const zone = 'Europe/Berlin';
  const alice = await signedIn(PEOPLE.alice);
  const tag = `${info.project.name}${info.retry}-${info.repeatEachIndex}`;
  const organization = await germanOrganization(alice, `Desks ${tag}`, 'en', zone);
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);

  // Admin → Products → Desks → Add: its wizard asks for the rows, a desk each, and opens its home.
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/admin/products`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.products.title'));
  const card = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { level: 2, name: 'Desks', exact: true }) });
  await card.getByRole('button', { name: t('app.products.add'), exact: true }).click();
  const wizard = page.getByRole('dialog').getByRole('form', { name: 'Desks' });
  const rows = wizard.getByLabel('Rows', { exact: true });
  await expect(rows).toHaveValue('North');
  await rows.fill('North\nSouth');
  await wizard.getByRole('button', { name: t('app.products.add'), exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/o/${organization}/p/shelf\\.desk$`), { timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Desks');

  // The wizard's rows are desks. The test plugin's template has no tree and its setup places nothing: the test places
  // the desks, as an admin would under Advanced, and adds a type (the template has none) and a booking today.
  const workspace = await productWorkspace(alice, organization, 'shelf.desk');
  const { items: desks } = await library<{ items: { id: string; name: string }[] }>('GET', '/resources?limit=100');
  const names = ['Desk A', 'Desk North', 'Desk South'];
  expect(desks.map((desk) => desk.name).sort()).toEqual(names);
  const idOf = (name: string) => desks.find((desk) => desk.name === name)?.id ?? '';
  for (const [position, name] of names.entries()) {
    await library('POST', `/workspaces/${workspace}/nodes`, { resource_id: idOf(name), position });
  }
  const north = idOf('Desk North');
  const type = await library<{ id: string }>('POST', '/booking-types', {
    workspace_id: workspace,
    name: 'Hot desk',
    approval: 'none',
    color: '#0d9488',
  });
  // The test plugin's template names no zone, so its workspace is in UTC: today is UTC's, which the pages show.
  const midnight = Date.parse(startOfDay(todayIn('UTC'), 'UTC'));
  await library('POST', '/bookings', {
    booking_type_id: type.id,
    start: new Date(midnight + 10 * 3_600_000).toISOString(),
    end: new Date(midnight + 12 * 3_600_000).toISOString(),
    resources: [{ resource_id: north }],
  });

  // Its home is the generic timeline, without the workspace page's switch of views: a row per desk, the booking on the
  // north desk's. A phone shows the calendar instead, as the workspace page does for a timeline (workspace-url.ts).
  await page.reload();
  if ((page.viewportSize()?.width ?? 1400) < 600) {
    await expect(page.locator('os-calendar').getByRole('button', { name: /^Desk North: Hot desk\b/ })).toBeVisible();
  } else {
    await expect(treeRows(page)).toHaveText(names);
    await expect(page.locator(`os-timeline .b-sch-event-wrap[data-resource-id="${north}"]`)).toHaveCount(1);
  }
  await expect(page.getByRole('group', { name: t('app.workspace.views') })).toHaveCount(0);

  // "Book a desk" is the generic list, with the booking.
  await pages(page).getByRole('link', { name: 'Book a desk', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/o/${organization}/p/shelf\\.desk/book$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Book a desk');
  const listed = page.locator('os-list .b-grid-row').filter({ hasText: 'Hot desk' });
  await expect(listed).toHaveCount(1);
  await expect(listed).toContainText('Desk North');
  await expect(page.getByRole('group', { name: t('app.workspace.views') })).toHaveCount(0);
  await alice.request.dispose();
});

test('the navigation keeps its place from a product’s page through the account’s menu', async ({ page }, info) => {
  const organization = await leaveOrganization(`Konto ${info.project.name}${info.retry}-${info.repeatEachIndex}`);
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/leave`);
  const nav = pages(page);
  await expect(nav.getByRole('link').first()).toBeVisible();
  const place = await nav.boundingBox();
  const names = await nav.getByRole('link').allTextContents();

  await (await personMenu(page, 'Alice')).getByRole('menuitem', { name: t('app.shell.account') }).click();
  const sections = page.getByRole('navigation', { name: t('app.settings.title') });
  // One of the account, one of the organization, one of the account again.
  for (const key of ['app.settings.profile', 'app.settings.notifications', 'app.settings.sessions']) {
    await sections.getByRole('link', { name: t(key), exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(t(key));
    expect(await nav.boundingBox(), t(key)).toEqual(place);
    expect(await nav.getByRole('link').allTextContents(), t(key)).toEqual(names);
  }
  await page.reload();
  await expect(nav.getByRole('link').first()).toBeVisible();
  expect(await nav.boundingBox(), 'opened by its address').toEqual(place);
});

test('the sidebar is collapsed to its icons, which stay where they are, and the page has its room', async ({
  page,
}, info) => {
  test.skip((page.viewportSize()?.width ?? 1400) < 600, 'a phone has the bar at the bottom');
  const organization = await leaveOrganization(`Leiste ${info.project.name}${info.retry}-${info.repeatEachIndex}`);
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/leave/calendar`);
  const nav = pages(page);
  const timeline = page.locator('os-timeline');
  await expect(timeline).toBeVisible();
  const width = async () => (await timeline.boundingBox())?.width ?? 0;
  const icons = () =>
    nav.locator('li svg').evaluateAll((all) =>
      all.map((icon) => {
        const { x, y } = icon.getBoundingClientRect();
        return [Math.round(x), Math.round(y)];
      }),
    );
  const before = { width: await width(), icons: await icons(), names: await nav.getByRole('link').allTextContents() };
  expect(before.icons.length).toBeGreaterThan(4);

  const collapse = nav.getByRole('button', { name: t('app.nav.collapse') });
  const expand = nav.getByRole('button', { name: t('app.nav.expand') });
  const place = await collapse.boundingBox();
  await collapse.hover();
  await expect(page.getByRole('tooltip', { name: t('app.nav.collapse') })).toBeVisible();
  await collapse.click();
  await expect(expand).toBeFocused();
  expect(await expand.boundingBox(), 'the button is under the pointer still').toEqual(place);
  await expect.poll(width).toBeGreaterThan(before.width + 150);
  expect(await icons()).toEqual(before.icons);
  // Nothing stands out of the strip, and each icon says its name.
  expect(await nav.evaluate((strip) => strip.scrollWidth - strip.clientWidth)).toBe(0);
  await nav.getByRole('link', { name: before.names[1] ?? '', exact: true }).hover();
  await expect(page.getByRole('tooltip', { name: before.names[1] ?? '', exact: true })).toBeVisible();

  // On another page, and after a reload.
  await nav.getByRole('link', { name: t('app.nav.people'), exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.people.title'));
  await expect(expand).toBeVisible();
  await page.reload();
  await expand.click();
  await expect(collapse).toBeVisible();
  expect(await nav.getByRole('link').allTextContents()).toEqual(before.names);
});

test('a page that is being left calls nobody back', async ({ page }, info) => {
  test.skip((page.viewportSize()?.width ?? 1400) < 600, 'a phone shows the calendar as a list');
  const organization = await leaveOrganization(`Weiter ${info.project.name}${info.retry}-${info.repeatEachIndex}`);
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/leave/calendar`);
  const calendar = page.locator('os-timeline');
  await expect(calendar.locator('.os-period')).toBeVisible();

  // The calendar tells its period, which the page writes into its address, in the moment the link is pressed: as it
  // does by itself a little after its width has changed.
  const people = await pages(page)
    .getByRole('link', { name: t('app.nav.people'), exact: true })
    .elementHandle();
  await calendar.evaluate((timeline, link) => {
    (link as HTMLElement).click();
    timeline.dispatchEvent(new CustomEvent('os-view-change', { detail: { view: 'week', date: '2027-03-01' } }));
  }, people);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.people.title'));
  await expect(page).toHaveURL(/\/people$/);
});

test.describe('on a tablet, with a finger', () => {
  test.use({ viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: true });

  test('the sidebar’s button stands over its icons and clear of them', async ({ page }, info) => {
    const organization = await leaveOrganization(`Tablet ${info.project.name}${info.retry}-${info.repeatEachIndex}`);
    await signIn(page, PEOPLE.alice, t);
    await page.goto(`/o/${organization}/leave`);
    const nav = pages(page);
    const button = nav.getByRole('button');
    const first = nav.getByRole('link').first();
    const middle = (part: Locator) =>
      part.evaluate((element) => {
        const { x, width } = element.getBoundingClientRect();
        return x + width / 2;
      });
    await expect(first).toBeVisible();
    for (const next of [t('app.nav.expand'), t('app.nav.collapse')]) {
      const [over, under] = [await button.boundingBox(), await first.boundingBox()];
      expect((over?.y ?? 0) + (over?.height ?? 0)).toBeLessThanOrEqual(under?.y ?? 0);
      expect(over?.width).toBeGreaterThanOrEqual(44);
      expect(await middle(button.locator('svg'))).toBeCloseTo(await middle(first.locator('svg')), 0);
      await button.click();
      await expect(button).toHaveAccessibleName(next);
    }
  });
});
