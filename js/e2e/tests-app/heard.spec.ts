/**
 * What the app says after something was done is read out by a screen reader (M11). A dialog hides the page behind it,
 * also still as it closes: a message that comes then is never read, nor always one that comes with its live region.
 * Here a dialog saves, a row's menu acts after its question, an item is booked and taken out of service in their
 * dialogs, and a file is imported: each message is given once to a region that could be heard already, or the focus
 * goes to it. In Chromium, where what floats fades; `heard.ts` watches the page.
 */
import type { Page } from '@playwright/test';
import { rowMenuEntry } from './admin';
import { type Api, asPerson, PEOPLE } from './api';
import { expect, test } from './fixtures';
import { type Given, given, listening } from './heard';
import { csvFile, germanOrganization, tagOf } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');

test.beforeEach(async ({ page }) => {
  // What fades does, whatever the machine asks for.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await listening(page);
  await signIn(page, PEOPLE.alice, t);
});

/** What becomes of a text that came into a live region: heard, or why not. */
function fate(entry: Given): string {
  if (entry.focused) return 'heard with the focus';
  if (entry.hidden) return `lost: ${entry.hidden} was hidden`;
  return entry.ready < 10 ? 'lost: it came with its region' : 'heard';
}

/** `text` is on the page, and was given to a screen reader once, so that it's heard. */
async function expectHeard(page: Page, text: string): Promise<void> {
  await expect(page.getByRole('status').filter({ hasText: text })).toBeVisible();
  const fates = async () => (await given(page)).filter((entry) => entry.text.includes(text)).map(fate);
  await expect.poll(async () => (await fates()).filter((each) => each.startsWith('heard'))).toHaveLength(1);
}

const ALL_WEEK = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, [{ start: '00:00', end: '24:00' }]]),
);

/** Equipment in an organization of Alice's, always open, with a loan item, and a category without items. */
async function shop(alice: Api, name: string): Promise<{ organization: string; item: string }> {
  const organization = await germanOrganization(alice, name, 'en', 'Europe/Berlin');
  await alice.app('POST', '/products/products.equipment', { answers: {} }, organization);
  const { categories } = await alice.library<{ categories: { resource_type_id: string; preset: string }[] }>(
    'GET',
    '/plugins/products/equipment',
    undefined,
    organization,
  );
  const { calendar_id } = await alice.library<{ calendar_id: string }>(
    'PUT',
    '/plugins/products/equipment/hours',
    { weeks: [{ days: ALL_WEEK }] },
    organization,
  );
  await alice.library('PATCH', `/calendars/${calendar_id}`, { holidays: [] }, organization);
  const category_id = categories.find(({ preset }) => preset === 'loan')?.resource_type_id;
  const item = await alice.library<{ id: string }>(
    'POST',
    '/plugins/products/equipment/items',
    { category_id, name: 'Tripod' },
    organization,
  );
  await alice.library(
    'POST',
    '/plugins/products/equipment/categories',
    { name: 'Spare parts', preset: 'loan' },
    organization,
  );
  return { organization, item: item.id };
}

test('a dialog that saves: the page behind it says so', async ({ page }, info) => {
  const organization = await germanOrganization(await asPerson(page), `Said ${tagOf('en', info)}`, 'en', 'UTC');
  await page.goto(`/o/${organization}/admin/members`);
  const row = page.getByRole('row').filter({ hasText: PEOPLE.alice.email });
  await row.getByRole('button', { name: t('app.members.groups'), exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: t('app.save'), exact: true }).click();
  await expect(dialog).toBeHidden();
  await expectHeard(page, t('app.members.groupsSaved', { name: PEOPLE.alice.name }));
});

test('a row’s menu that asks first: the page says what is gone', async ({ page }, info) => {
  const { organization } = await shop(await asPerson(page), `Menu ${tagOf('en', info)}`);
  await page.goto(`/o/${organization}/equipment/catalogue`);
  const row = page.getByRole('row').filter({ hasText: 'Spare parts' });
  await (await rowMenuEntry(row, t('app.equipment.catalogue.deleteCategory'))).click();
  // The menu stands at the window's foot, and makes room there for its question: the answer can be pressed.
  await (await rowMenuEntry(row, t('app.equipment.catalogue.deleteCategoryConfirm'))).click();
  await expect(row).toBeHidden();
  const text = t('app.equipment.catalogue.categoryDeleted', { name: 'Spare parts' });
  await expectHeard(page, text);
  // The focus is where the page puts it.
  await expect(page.getByRole('status').filter({ hasText: text })).toBeFocused();
});

test('an item booked, then taken out of service, each in its dialog', async ({ page }, info) => {
  const { organization, item } = await shop(await asPerson(page), `Booked ${tagOf('en', info)}`);
  await page.goto(`/o/${organization}/r/${item}`);
  await page.getByRole('button', { name: t('app.equipment.item.book'), exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: t('app.equipment.book.submit'), exact: true }).click();
  await expectHeard(page, t('app.equipment.find.booked', { name: 'Tripod' }));

  const takeOut = t('app.equipment.item.takeOut');
  await page.getByRole('button', { name: takeOut, exact: true }).click();
  await dialog.getByRole('button', { name: takeOut, exact: true }).click();
  await expectHeard(page, t('app.equipment.item.takenOut', { name: 'Tripod' }));
});

test('an import that is done', async ({ page }, info) => {
  const { organization } = await shop(await asPerson(page), `Import ${tagOf('en', info)}`);
  await page.goto(`/o/${organization}/people/import`);
  await page
    .getByLabel(t('app.people.import.file'))
    .setInputFiles(csvFile(['Name;Email', 'Cy;cy.heard@x.example', 'Di;di.heard@x.example']));
  await page.getByRole('button', { name: t('app.people.import.check'), exact: true }).click();
  await page.getByRole('button', { name: t('app.people.import.apply'), exact: true }).click();
  await expectHeard(page, 'Imported 2 people.');
});
