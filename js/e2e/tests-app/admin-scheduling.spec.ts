/**
 * The organization's scheduling and integration screens in the browser: Alice
 * makes an empty workspace, exports it, and makes another from that file after a check, then deletes it by typing its
 * name; makes a resource type with a choice field, a calendar with Bavaria's holidays whose December names Christmas,
 * and three resources (one with the choice's value, one a member), each in a dialog over its list; makes a webhook whose secret shows once and is kept
 * nowhere, and pings it; opens Plugins; downloads the bookings CSV.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { closedSaying, misplacedChoices, openedOver, openSection, unstyledButtons } from './admin';
import { every, invite, PEOPLE, personFor, readSeed, signedIn } from './api';
import { choicesOf, choose, expectDay, setDay, setTime } from './controls';
import { expect, test } from './fixtures';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
const AREA = 'app.admin.title';

function heading(page: Page) {
  return page.getByRole('heading', { level: 1 });
}

test('Alice makes a workspace, exports it, makes another from the file, and deletes that one', async ({ page }) => {
  test.slow();
  const run = test.info().retry + 1;
  const organization = readSeed().organization;
  const name = `Scheduling ${run}`;
  const copy = `${name} copy`;

  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/admin/organization`);
  await openSection(page, AREA, 'app.admin.workspaces', t);
  await page.getByRole('link', { name: t('app.adminWorkspaces.new'), exact: true }).click();
  await expect(heading(page)).toHaveText(t('app.adminWorkspaces.new'));
  await page.getByLabel(t('app.adminWorkspaces.name'), { exact: true }).fill(name);
  await choose(page.getByLabel(t('app.adminWorkspaces.timeZone'), { exact: true }), { value: 'Europe/Berlin' });
  await page.getByRole('button', { name: t('app.adminWorkspaces.create'), exact: true }).click();
  await expect(page.getByRole('navigation', { name: name, exact: true })).toBeVisible();
  await expect(heading(page)).toHaveText(t('app.workspaceAdmin.settings'));

  // The export, with the tree's resources: the file holds the workspace, renamed here for the copy.
  await page.getByLabel(t('app.adminWorkspaces.withResources'), { exact: true }).check();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: t('app.adminWorkspaces.download'), exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(`${name}.json`);
  const document = JSON.parse(readFileSync(await download.path(), 'utf8')) as {
    name: string;
    workspace: { name: string; time_zone: string };
  };
  expect(document.workspace).toMatchObject({ name, time_zone: 'Europe/Berlin' });
  mkdirSync(test.info().outputDir, { recursive: true });
  const file = join(test.info().outputDir, 'copy.json');
  writeFileSync(file, JSON.stringify({ ...document, name: copy, workspace: { ...document.workspace, name: copy } }));

  // A workspace from the file: described, checked, then made.
  await page.getByRole('link', { name: t('app.adminWorkspaces.all'), exact: true }).click();
  await page.getByRole('link', { name: t('app.adminWorkspaces.new'), exact: true }).click();
  await expect(heading(page)).toHaveText(t('app.adminWorkspaces.new'));
  await page.getByLabel(t('app.adminWorkspaces.from.file'), { exact: true }).check();
  await page.getByLabel(t('app.adminWorkspaces.file'), { exact: true }).setInputFiles(file);
  await expect(page.getByRole('heading', { level: 3, name: copy })).toBeVisible();
  await page.getByRole('button', { name: t('app.adminWorkspaces.check'), exact: true }).click();
  await expect(page.getByText(t('app.adminWorkspaces.wouldCreate', { name: copy }))).toBeVisible();
  await page.getByRole('button', { name: t('app.adminWorkspaces.create'), exact: true }).click();
  await expect(page.getByText(t('app.adminWorkspaces.created', { name: copy }))).toBeVisible();
  await expect(page.getByRole('navigation', { name: copy, exact: true })).toBeVisible();
  await expect(heading(page)).toHaveText(t('app.workspaceAdmin.settings'));

  // Deleting it asks for its name first.
  await page.getByRole('button', { name: t('app.adminWorkspaces.delete'), exact: true }).click();
  const dialog = page.getByRole('dialog', { name: t('app.adminWorkspaces.deleteTitle', { name: copy }) });
  const confirm = dialog.getByRole('button', { name: t('app.delete'), exact: true });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(t('app.adminWorkspaces.typeName', { name: copy }), { exact: true }).fill(copy);
  await confirm.click();
  await expect(page.getByText(t('app.adminWorkspaces.deleted', { name: copy }))).toBeVisible();
  // Gone from the list and from the navigation, where the other one is in both.
  await expect(page.getByRole('link', { name: copy, exact: true })).toHaveCount(0);
  await expect(page.getByRole('main').getByRole('link', { name, exact: true })).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: t('app.nav.label'), exact: true }).getByRole('link', { name, exact: true }),
  ).toBeVisible();
});

test('Alice makes a resource type with a choice, a calendar with Bavaria’s holidays, and three resources', async ({
  page,
}) => {
  test.slow();
  const run = test.info().retry + 1;
  const organization = readSeed().organization;
  const alice = await signedIn(PEOPLE.alice);
  // A member of this test's own: Bob's person resource may exist already, and a person is one resource at most; Carol
  // is the OIDC spec's.
  const lena = personFor('lena', test.info().retry);
  const lenaId = await invite(alice, organization, lena);
  const type = `Lab bench ${run}`;
  const calendar = `Bavaria ${run}`;

  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/admin/organization`);

  // A resource type with a choice field.
  await openSection(page, AREA, 'app.admin.resourceTypes', t);
  await page.getByRole('link', { name: t('app.resourceTypes.new'), exact: true }).click();
  const newType = await openedOver(page, t('app.resourceTypes.new'));
  await newType.getByLabel(t('app.resourceTypes.name'), { exact: true }).fill(type);
  await newType.getByRole('button', { name: t('app.fieldDefs.add'), exact: true }).click();
  const field = newType.getByRole('group', { name: t('app.fieldDefs.row', { n: 1 }) });
  await field.getByLabel(t('app.fieldDefs.label'), { exact: true }).fill('Floor');
  await choose(field.getByLabel(t('app.fieldDefs.type'), { exact: true }), { value: 'select' });
  await field.getByLabel(t('app.fieldDefs.options'), { exact: true }).fill('1=First\n2=Second');
  await newType.getByRole('button', { name: t('app.resourceTypes.create'), exact: true }).click();
  await closedSaying(page, t('app.admin.added', { name: type }));

  // A calendar in Berlin with Bavaria's public holidays: its December names Christmas.
  await openSection(page, AREA, 'app.admin.calendars', t);
  await page.getByRole('link', { name: t('app.calendars.new'), exact: true }).click();
  const newCalendar = await openedOver(page, t('app.calendars.new'));
  await newCalendar.getByLabel(t('app.calendars.name'), { exact: true }).fill(calendar);
  await choose(newCalendar.getByLabel(t('app.calendars.timeZone'), { exact: true }), { value: 'Europe/Berlin' });
  await newCalendar.getByRole('button', { name: t('app.calendars.addHolidays'), exact: true }).click();
  const holidays = newCalendar.getByRole('group', { name: t('app.calendars.holidayRow', { n: 1 }) });
  await choose(holidays.getByLabel(t('app.calendars.country'), { exact: true }), { value: 'DE' });
  const region = holidays.getByLabel(t('app.calendars.region'), { exact: true });
  await expect.poll(() => choicesOf(region)).toContain('Bayern');
  await choose(region, { value: 'BY' });
  await newCalendar.getByRole('button', { name: t('app.calendars.create'), exact: true }).click();
  await closedSaying(page, t('app.admin.added', { name: calendar }));
  // Its working hours, from its row.
  await page
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: calendar, exact: true }) })
    .getByRole('button', { name: t('app.calendars.workingHours') })
    .click();
  const hours = await openedOver(page, t('app.calendars.workingHoursOf', { name: calendar }));
  const year = new Date().getUTCFullYear();
  const december = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    Date.UTC(year, 11, 1),
  );
  for (let month = new Date().getUTCMonth(); month < 11; month += 1) {
    await hours.getByRole('button', { name: t('app.calendars.nextMonth'), exact: true }).click();
  }
  // The month before stands before the next one, though a dialog's own buttons go the other way.
  const [previous, next] = await Promise.all(
    ['app.calendars.previousMonth', 'app.calendars.nextMonth'].map((code) =>
      hours.getByRole('button', { name: t(code), exact: true }).boundingBox(),
    ),
  );
  expect((previous?.x ?? 0) + (previous?.width ?? 0)).toBeLessThan(next?.x ?? 0);
  const preview = hours.getByRole('table', { name: december });
  await expect(preview.getByRole('row').filter({ hasText: 'Dec 25' })).toContainText('Christmas');
  await page.keyboard.press('Escape');
  await expect(hours).toHaveCount(0);

  // Three resources: one with the choice's value, one plain, one a member.
  await openSection(page, AREA, 'app.admin.resources', t);
  const made: string[] = [];
  for (const [index, name] of [`Bench ${run}A`, `Bench ${run}B`, lena.name].entries()) {
    await page.getByRole('link', { name: t('app.resources.new'), exact: true }).click();
    const form = await openedOver(page, t('app.resources.new'));
    await choose(form.getByLabel(t('app.resources.type'), { exact: true }), type);
    await form.getByLabel(t('app.resources.name'), { exact: true }).fill(name);
    if (index === 0) await choose(form.getByLabel('Floor', { exact: true }), { value: '2' });
    if (index === 2) {
      await form.getByRole('combobox', { name: t('app.resources.findPerson') }).fill(lena.name);
      await page.getByRole('option', { name: lena.name, exact: true }).click();
    }
    await form.getByRole('button', { name: t('app.resources.create'), exact: true }).click();
    await closedSaying(page, t('app.admin.added', { name }));
    made.push(name);
  }
  const resources = await every<{ name: string; fields: Record<string, unknown>; user_id: string | null }>(
    alice,
    '/resources?limit=1000',
    organization,
  );
  const byName = (name: string) => resources.find((resource) => resource.name === name);
  expect(byName(made[0] ?? '')?.fields).toEqual({ floor: '2' });
  expect(byName(made[1] ?? '')?.fields).toEqual({});
  expect(byName(made[2] ?? '')?.user_id).toBe(lenaId);
});

test.describe('on a German desktop', () => {
  test.use({ locale: 'de-DE' });

  test('Alice types a calendar’s hours, a later pattern and an exception as they are written there', async ({
    page,
  }) => {
    const de = textsOf('de');
    const organization = readSeed().organization;
    const alice = await signedIn(PEOPLE.alice);
    const name = `Werkstatt ${test.info().retry + 1}`;
    await signIn(page, PEOPLE.alice, de);
    await page.goto(`/o/${organization}/admin/organization`);
    await openSection(page, AREA, 'app.admin.calendars', de);
    await page.getByRole('link', { name: de('app.calendars.new'), exact: true }).click();
    const form = await openedOver(page, de('app.calendars.new'));
    await form.getByLabel(de('app.calendars.name'), { exact: true }).fill(name);
    await form.getByLabel(de('app.calendars.mode.own'), { exact: true }).check();
    const friday = form.getByRole('group', { name: 'Freitag', exact: true });
    await setTime(friday.first().getByLabel(de('app.calendars.end'), { exact: true }), '14:30');
    await form.getByRole('button', { name: de('app.calendars.addPattern'), exact: true }).click();
    const from = form.getByLabel(de('app.calendars.from'), { exact: true });
    await setDay(from, '2027-07-01');
    // As it's written there: the day, then the month.
    await expect(from).toHaveText(/01\.07\.2027/);
    await form.getByRole('button', { name: de('app.calendars.addException'), exact: true }).click();
    const exception = form.getByRole('group', { name: de('app.calendars.exceptionRow', { n: 1 }), exact: true });
    await setDay(exception.getByLabel(de('app.calendars.firstDay'), { exact: true }), '2027-03-04');
    // The last day follows the first until it's typed.
    await expectDay(exception.getByLabel(de('app.calendars.lastDay'), { exact: true }), '2027-03-04');
    await setDay(exception.getByLabel(de('app.calendars.lastDay'), { exact: true }), '2027-03-05');
    await form.getByRole('button', { name: de('app.calendars.create'), exact: true }).click();
    await closedSaying(page, de('app.admin.added', { name }));

    interface Calendar {
      name: string;
      weeks: { from: string | null; days: Record<string, { start: string; end: string }[]> }[];
      exceptions: { start_date: string; end_date: string }[];
    }
    const made = (await every<Calendar>(alice, '/calendars?limit=100', organization)).find(
      (item) => item.name === name,
    );
    expect(made?.weeks.map((week) => week.from)).toEqual([null, '2027-07-01']);
    expect(made?.weeks[0]?.days.fri).toEqual([{ start: '09:00', end: '14:30' }]);
    expect(made?.exceptions).toMatchObject([{ start_date: '2027-03-04', end_date: '2027-03-05' }]);
  });
});

test('Alice makes a webhook whose secret shows once, pings it, opens Plugins and downloads the bookings', async ({
  page,
}) => {
  test.slow();
  const run = test.info().retry + 1;
  const organization = readSeed().organization;
  const alice = await signedIn(PEOPLE.alice);
  const workspace = await alice.library<{ id: string; name: string }>(
    'POST',
    '/workspaces',
    { name: `Exports ${run}`, time_zone: 'Europe/Berlin' },
    organization,
  );
  const url = `https://hooks.example/open-scheduler-${run}`;

  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/admin/organization`);

  // The secret is on the page once, and nowhere else: not in the address, the storage or the history.
  await openSection(page, AREA, 'app.admin.webhooks', t);
  await page.getByRole('link', { name: t('app.webhooks.new'), exact: true }).click();
  const adding = page.getByRole('dialog', { name: t('app.webhooks.new') });
  await expect(adding).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/webhooks\/new$/);
  // Back closes it, and the link opens it again.
  await page.goBack();
  await expect(adding).toBeHidden();
  await expect(heading(page)).toHaveText(t('app.admin.webhooks'));
  await page.getByRole('link', { name: t('app.webhooks.new'), exact: true }).click();
  // With something entered, Back asks first.
  const address = adding.getByLabel(t('app.webhooks.url'), { exact: true });
  await address.fill(url);
  await page.goBack();
  await expect(adding.getByText(t('app.discard.question'), { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/webhooks\/new$/);
  await adding.getByRole('button', { name: t('app.discard.no'), exact: true }).click();
  await expect(address).toHaveValue(url);
  await adding.getByLabel(t('app.webhooks.everyEvent'), { exact: true }).check();
  await adding.getByRole('button', { name: t('app.webhooks.create'), exact: true }).click();
  await expect(adding).toBeHidden();
  await expect(page).toHaveURL(/\/admin\/webhooks$/);
  await expect(page.getByText(t('app.webhooks.created'))).toBeVisible();
  const secret = await page.getByLabel(t('app.webhooks.secret'), { exact: true }).inputValue();
  expect(secret.length).toBeGreaterThan(16);
  const kept = await page.evaluate(() => [
    window.location.href,
    JSON.stringify({ ...window.localStorage }),
    JSON.stringify({ ...window.sessionStorage }),
    JSON.stringify(window.history.state),
  ]);
  expect(kept.filter((text) => text.includes(secret))).toEqual([]);
  await page.getByRole('link', { name: url, exact: true }).click();
  await expect(heading(page)).toHaveText(url);
  const values = await page
    .locator('input, textarea')
    .evaluateAll((fields) => fields.map((field) => (field as HTMLInputElement).value));
  expect(values).not.toContain(secret);
  await expect(page.locator('body')).not.toContainText(secret);
  await page.getByRole('button', { name: t('app.webhooks.ping'), exact: true }).click();
  // Nobody has that address: the page waits for the delivery and says that it failed.
  await expect(page.getByText(t('app.webhooks.pingFailed', { result: '' }).trim())).toBeVisible({ timeout: 30_000 });

  // The plugins the server runs: CSV among them.
  await openSection(page, AREA, 'app.admin.plugins', t);
  await expect(page.getByRole('region', { name: 'CSV files', exact: true })).toBeVisible();

  // The bookings of a workspace as CSV, under the server's name, with a header row.
  await openSection(page, AREA, 'app.admin.data', t);
  const bookings = page.getByRole('form', { name: t('app.data.bookings') });
  await choose(bookings.getByLabel(t('app.data.workspace'), { exact: true }), workspace.name);
  const [csv] = await Promise.all([
    page.waitForEvent('download'),
    bookings.getByRole('button', { name: t('app.data.downloadBookings'), exact: true }).click(),
  ]);
  expect(csv.suggestedFilename()).toMatch(/\.csv$/);
  const header =
    readFileSync(await csv.path(), 'utf8')
      .replace(/^﻿/, '')
      .split(/\r?\n/)[0] ?? '';
  expect(header.split(',').length).toBeGreaterThan(3);
});

test('the new forms show each checkbox and radio beside its label, and style their buttons', async ({ page }) => {
  test.slow();
  const organization = readSeed().organization;
  await signIn(page, PEOPLE.alice, t);
  const laidOut = async (where: string) => {
    expect(await misplacedChoices(page), where).toEqual([]);
    expect(await unstyledButtons(page), where).toEqual([]);
  };

  await page.goto(`/o/${organization}/admin/advanced/workspaces/new`);
  await expect(heading(page)).toHaveText(t('app.adminWorkspaces.new'));
  await laidOut('a new workspace');

  await page.goto(`/o/${organization}/admin/advanced/resource-types/new`);
  const type = await openedOver(page, t('app.resourceTypes.new'));
  await type.getByRole('button', { name: t('app.fieldDefs.add'), exact: true }).click();
  await laidOut('a new resource type with a field');

  await page.goto(`/o/${organization}/admin/advanced/calendars/new`);
  const calendar = await openedOver(page, t('app.calendars.new'));
  await calendar.getByRole('button', { name: t('app.calendars.addHolidays'), exact: true }).click();
  await choose(
    calendar
      .getByRole('group', { name: t('app.calendars.holidayRow', { n: 1 }) })
      .getByLabel(t('app.calendars.country'), { exact: true }),
    { value: 'DE' },
  );
  await calendar.getByRole('button', { name: t('app.calendars.addException'), exact: true }).click();
  await calendar
    .getByRole('group', { name: t('app.calendars.exceptionRow', { n: 1 }) })
    .getByLabel(t('app.calendars.exception.hours'), { exact: true })
    .check();
  await laidOut('a new calendar with holidays and an exception');
  // A day's hours on one line: its start and end side by side.
  const monday = calendar
    .getByRole('group', {
      name: new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(new Date(Date.UTC(2026, 0, 5))),
    })
    .first();
  const start = await monday.getByLabel(t('app.calendars.start'), { exact: true }).boundingBox();
  const end = await monday.getByLabel(t('app.calendars.end'), { exact: true }).boundingBox();
  expect(Math.abs((start?.y ?? 0) - (end?.y ?? 1000))).toBeLessThan(4);

  await page.goto(`/o/${organization}/admin/webhooks/new`);
  await expect(page.getByRole('dialog', { name: t('app.webhooks.new') })).toBeVisible();
  await page.getByText(t('app.events.kind.booking'), { exact: true }).first().click();
  await page.getByLabel(t('app.webhooks.workspaceMode.chosen'), { exact: true }).check();
  await laidOut('a new webhook');

  await page.goto(`/o/${organization}/admin/data`);
  await expect(heading(page)).toHaveText(t('app.admin.data'));
  await page.getByLabel(t('app.data.resourcesScope.one'), { exact: true }).check();
  await laidOut('the data exports');
});
