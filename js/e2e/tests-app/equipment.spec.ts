/**
 * Equipment & rooms (M10 spec §6.3), in an organization of its own in Germany, on the real clock: an admin adds
 * Equipment and opens it all week, all day, without public holidays, in a zone where it is day now, so the test doesn't
 * depend on the day or the hour. A borrower finds a camera on Find & book and books it at the time the page starts
 * with; the desk hands it over on Today at the desk (the borrower has it on loan in My bookings), sees it due back,
 * takes it back early with a problem and out of service. The borrower then sees on Find & book that it isn't free
 * tomorrow, with why; the desk puts it back in service and it is free again. A drone needs a qualification the
 * borrower doesn't have: Find & book offers no "Book" for it, and its page tells them what they need.
 */
import type { Browser, Locator, Page } from '@playwright/test';
import { type Api, addDays, asPerson, every, invite, PEOPLE, type Person, person } from './api';
import { dayOf, expectNoWords, setDay } from './controls';
import { inFilters } from './equipment-find';
import { expect, test, watch } from './fixtures';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

type T = ReturnType<typeof textsOf>;

/**
 * Equipment's zone: Berlin, or where it is day now (06:00–21:00), so that Find & book's first hour and the desk's day
 * fit in one day there whenever the test runs on the real clock.
 */
const ZONES = ['Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo'];
const EQUIPMENT = 'products.equipment';
const ALL_DAY = [{ start: '00:00', end: '24:00' }];
const WEEK = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, ALL_DAY]));

interface Shop {
  organization: string;
  workspace: string;
  desk: Person;
  borrower: Person;
  camera: string;
  drone: string;
}

/** The engine's words, which Equipment's pages never say (M10 spec §9); "booking" is Equipment's own. */
const ENGINE = /workspace|resource|arbeitsbereich|ressource|buchungstyp|buchungsart/i;
async function speaksEquipment(page: Page): Promise<void> {
  await expectNoWords(page, ENGINE);
}

/** A message's text up to its first placeholder: what a test can match of an ICU message `textsOf` doesn't fill. */
const lead = (t: T, key: string) => t(key).split('{')[0]?.trim() ?? '';

/** Minutes since midnight now, in `zone`. */
function minutesIn(zone: string): number {
  const [hour = 0, minute = 0] = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(new Date())
    .split(':')
    .map(Number);
  return hour * 60 + minute;
}

/** The first of `ZONES` where it is day now. */
function dayZone(): string {
  const found = ZONES.find((zone) => minutesIn(zone) >= 6 * 60 && minutesIn(zone) < 21 * 60);
  if (!found) throw new Error('it is night everywhere');
  return found;
}

/**
 * An organization with Equipment, open every day all day and without public holidays: a camera (a loan item) and a
 * drone (a loan item that needs a qualification) at its site; a desk worker with the desk's role; a borrower.
 */
async function shop(alice: Api, tag: string, language: Language): Promise<Shop> {
  const organization = (await alice.app<{ id: string }>('POST', '/organizations', { name: `Equipment ${tag}` })).id;
  await alice.app(
    'PATCH',
    '/organization',
    { country: 'DE', region: 'BY', time_zone: dayZone(), language },
    organization,
  );
  await alice.app('POST', `/products/${EQUIPMENT}`, { answers: {} }, organization);
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  const equipment = await library<{
    workspace_id: string;
    categories: { resource_type_id: string; preset: string }[];
  }>('GET', '/plugins/products/equipment');
  const workspace = equipment.workspace_id;
  const { calendar_id } = await library<{ calendar_id: string }>('PUT', '/plugins/products/equipment/hours', {
    weeks: [{ days: WEEK }],
  });
  await library('PATCH', `/calendars/${calendar_id}`, { holidays: [] });

  const loan = equipment.categories.find((category) => category.preset === 'loan');
  if (!loan) throw new Error('Equipment has no loan category');
  const nodes = await library<{ id: string; parent_id: string | null; resource_id: string | null }[]>(
    'GET',
    `/workspaces/${workspace}/nodes`,
  );
  const site = nodes.find((node) => node.parent_id === null && node.resource_id === null);
  const item = async (name: string) => {
    const made = await library<{ id: string }>('POST', '/resources', { resource_type_id: loan.resource_type_id, name });
    await library('POST', `/workspaces/${workspace}/nodes`, { resource_id: made.id, parent_id: site?.id ?? null });
    return made.id;
  };
  const camera = await item(CAMERA);
  const drone = await item(DRONE);
  await library('PATCH', `/plugins/products/equipment/items/${drone}`, { qualification_required: true });

  const desk = person(`Desk-${tag}`);
  const borrower = person(`Ben-${tag}`);
  const deskId = await invite(alice, organization, desk);
  await invite(alice, organization, borrower);
  const roles = await every<{ id: string; external_id: string | null }>(alice, '/roles?limit=100', organization);
  for (const [key, scope] of [
    ['desk', workspace],
    ['desk:organization', null],
  ] as const) {
    const role = roles.find((found) => found.external_id === `product:${EQUIPMENT}:${key}`);
    if (!role) throw new Error(`no role ${key}`);
    await library('POST', '/role-assignments', {
      role_id: role.id,
      principal: { kind: 'user', id: deskId },
      workspace_id: scope,
    });
  }
  return { organization, workspace, desk, borrower, camera, drone };
}

const CAMERA = 'Camera';
const DRONE = 'Drone';

/** Another person's browser, signed in. */
async function pageOf(browser: Browser, from: Page, who: Person, t: T, locale?: string): Promise<Page> {
  const context = await browser.newContext({ locale, viewport: from.viewportSize() ?? undefined });
  const page = await context.newPage();
  await watch(page);
  await signIn(page, who, t);
  return page;
}

/** An item's row on Find & book. */
function found(page: Page, t: T, name: string): Locator {
  return page
    .getByRole('region', { name: t('app.equipment.find.items'), exact: true })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name, exact: true }) });
}

/** A loan's row in one of the desk's lists. */
function deskRow(page: Page, t: T, list: string, name: string): Locator {
  return page
    .getByRole('region', { name: t(list), exact: true })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name, exact: true }) });
}

test('Equipment: found and booked, handed over, returned broken and out of service, back in service', async ({
  page,
  browser,
  locale,
}, info) => {
  test.slow();
  const language: Language = locale?.startsWith('de') ? 'de' : 'en';
  const t = textsOf(language);
  const tag = `${info.project.name}${info.retry}`;
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const made = await shop(alice, tag, language);
  const base = `/o/${made.organization}`;
  const free = t('app.equipment.find.free');
  const book = t('app.equipment.find.book');

  // The borrower finds the camera at the time the page starts with, and books it.
  const ben = await pageOf(browser, page, made.borrower, t, locale);
  await ben.goto(`${base}/equipment`);
  const camera = found(ben, t, CAMERA);
  await expect(camera).toContainText(free);
  await speaksEquipment(ben);
  await camera.getByRole('button', { name: book, exact: true }).click();
  const dialog = ben.getByRole('dialog', { name: t('app.equipment.book.title', { name: CAMERA }) });
  await expect(dialog.getByRole('status')).not.toContainText(lead(t, 'app.equipment.book.checking'));
  await dialog.getByRole('button', { name: t('app.equipment.book.submit'), exact: true }).click();
  await expect(
    ben.getByRole('status').filter({ hasText: t('app.equipment.find.booked', { name: CAMERA }) }),
  ).toBeVisible();
  await expect(dialog).toHaveCount(0);

  // The desk hands it over.
  const desk = await pageOf(browser, page, made.desk, t, locale);
  await desk.goto(`${base}/equipment/desk`);
  const handOver = deskRow(desk, t, 'app.equipment.desk.handOver', CAMERA);
  await expect(handOver).toContainText(t('app.equipment.desk.for', { name: made.borrower.name }));
  await speaksEquipment(desk);
  const checkOut = handOver.getByRole('button', { name: t('app.handover.checkOut'), exact: true });
  if ((desk.viewportSize()?.width ?? 0) >= 600) {
    const measured = (part: Locator) => part.evaluate((element) => element.getBoundingClientRect().toJSON() as DOMRect);
    // At the line's right edge, as "Return" is in the other lists.
    const place = await measured(checkOut);
    expect((await measured(handOver)).right - place.right).toBeLessThanOrEqual(20);
    // With a comment, the button keeps its place and the field is wide enough to write in.
    await handOver.getByRole('button', { name: t('app.approvals.addComment'), exact: true }).click();
    const comment = handOver.getByLabel(t('app.approvals.comment'), { exact: true });
    await comment.fill('With its charger.');
    expect((await measured(comment)).width).toBeGreaterThan(240);
    expect((await measured(checkOut)).right).toBeCloseTo(place.right, 0);
  }
  await checkOut.click();
  await expect(handOver).toHaveCount(0);
  await expect(desk.getByRole('region', { name: t('app.equipment.desk.handOver'), exact: true })).toContainText(
    t('app.equipment.desk.noHandOver'),
  );

  // The borrower has it on loan.
  await ben.goto(`${base}/equipment/bookings`);
  const onLoan = ben.getByRole('region', { name: t('app.equipment.bookings.out'), exact: true });
  await expect(onLoan).toContainText(CAMERA);
  await expect(onLoan).toContainText(lead(t, 'app.equipment.bookings.dueBack'));
  await speaksEquipment(ben);

  // It is due back today; it comes back early with a problem, and out of service.
  const due = deskRow(desk, t, 'app.equipment.desk.dueBack', CAMERA);
  await expect(due).toContainText(lead(t, 'app.equipment.desk.dueAt'));
  await due.getByRole('button', { name: t('app.handover.return'), exact: true }).click();
  await expect(due.getByLabel(t('app.equipment.return.release'))).toBeChecked();
  await due.getByLabel(t('app.equipment.return.problem')).fill('Ben dropped it.');
  await due.getByLabel(t('app.equipment.return.outOfService')).check();
  // The item's own note, which everyone who sees the item reads; the problem stays on the loan.
  await expect(due).toContainText(t('app.equipment.item.noteHint'));
  await due.getByLabel(t('app.equipment.return.outageNote')).fill('The lens is cracked.');
  await due.getByRole('button', { name: t('app.equipment.return.confirm'), exact: true }).click();
  await expect(due).toHaveCount(0);
  const out = deskRow(desk, t, 'app.equipment.desk.outOfService', CAMERA);
  await expect(out).toContainText('The lens is cracked.');
  await expect(out).not.toContainText('Ben dropped it.');
  await expect(desk.getByRole('region', { name: t('app.equipment.desk.dueBack'), exact: true })).toContainText(
    t('app.equipment.desk.noDueBack'),
  );
  await expect(desk.getByRole('alert')).toHaveCount(0);

  // The borrower sees that it isn't free tomorrow, and why. (Today the hour after its released loan's step is.)
  await ben.goto(`${base}/equipment`);
  await inFilters(ben, t, async () => {
    const startDay = ben.getByLabel(t('app.equipment.find.startDay'), { exact: true });
    await setDay(startDay, addDays(await dayOf(startDay), 1));
    const onlyFree = ben.getByRole('switch', { name: t('app.equipment.find.onlyFree') });
    await onlyFree.click();
    await expect(onlyFree).not.toBeChecked();
  });
  // Out of service then, the plugin's sentence, not "already booked".
  const outThen = { en: `${CAMERA} is out of service then.`, de: `${CAMERA} ist dann außer Betrieb.` }[language];
  await expect(camera).toContainText(outThen);
  await expect(camera).not.toContainText(free);
  await expect(camera.getByRole('button', { name: book, exact: true })).toHaveCount(0);

  // The desk puts it back in service; it is free again.
  await out.getByRole('button', { name: t('app.equipment.desk.reopen'), exact: true }).click();
  await out.getByRole('button', { name: t('app.equipment.desk.reopenConfirm'), exact: true }).click();
  await expect(out).toHaveCount(0);
  await expect(desk.getByRole('region', { name: t('app.equipment.desk.outOfService'), exact: true })).toContainText(
    t('app.equipment.desk.noneOut'),
  );
  await ben.reload();
  await expect(camera).toContainText(free);
  await expect(camera.getByRole('button', { name: book, exact: true })).toBeVisible();

  // The drone needs a qualification the borrower doesn't have: Find & book and its page say so, without "Book".
  const drone = found(ben, t, DRONE);
  await expect(drone.getByText(t('app.equipment.item.needsQualification'), { exact: true })).toBeVisible();
  await expect(drone.getByRole('button', { name: book, exact: true })).toHaveCount(0);
  await drone.getByRole('link', { name: DRONE, exact: true }).click();
  await expect(ben.getByText(t('app.equipment.item.needsQualification'))).toBeVisible();
  await expect(ben.getByRole('button', { name: t('app.equipment.item.book'), exact: true })).toHaveCount(0);
  await expect(ben.getByRole('alert')).toHaveCount(0);

  await ben.context().close();
  await desk.context().close();
});
