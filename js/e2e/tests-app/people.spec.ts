/**
 * People and Locations in the app (M10 spec §4.1, §4.2), as the organization's admin, in the organization the setup
 * made (its country and time zone set People up): a team added to the lists; a CSV file refused, with the reason in its
 * row; two people imported from another, one the other's manager; one person's working week and location changed; a
 * location added; the list filtered by it; the other invited, the email received, and the invitation withdrawn from
 * their page. In a dialog with something entered, Back asks first. Names carry the project and the retry, since the
 * projects share the organization.
 */
import type { Locator, Page } from '@playwright/test';
import { mails, PEOPLE, readSeed } from './api';
import { choose, expectChosen } from './controls';
import { expect, test } from './fixtures';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

/** The texts with a plural, which `textsOf` doesn't fill. */
const PLURALS: Record<Language, { imported: string; inviteOne: string; invitedOne: string }> = {
  en: { imported: 'Imported 2 people.', inviteOne: 'Invite 1 person', invitedOne: 'Invited 1.' },
  de: { imported: '2 Personen importiert.', inviteOne: '1 Person einladen', invitedOne: '1 eingeladen.' },
};

test('People: the lists, an import, a week and a location, a new location, an invitation', async ({
  page,
  locale,
}, info) => {
  test.slow();
  const language: Language = locale?.startsWith('de') ? 'de' : 'en';
  const t = textsOf(language);
  const plural = PLURALS[language];
  const tag = `${info.project.name}${info.retry}`;
  const team = `Sales ${tag}`;
  const ana = { name: `Ana ${tag}`, email: `ana.${tag}@x.example` };
  const bo = { name: `Bo ${tag}`, email: `bo.${tag}@x.example` };
  const berlin = `Berlin ${tag}`;
  const org = readSeed().organization;
  const narrow = (page.viewportSize()?.width ?? 1400) < 600;
  const nav = page.getByRole('navigation', { name: t('app.nav.label') });
  const open = async (name: string) => {
    if (narrow) await nav.getByRole('button', { name: t('app.nav.more') }).click();
    await nav.getByRole('link', { name, exact: true }).click();
  };
  const status = (text: string) => page.getByRole('status').filter({ hasText: text });

  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${org}`);
  await open(t('app.nav.people'));
  await expect(page).toHaveURL(new RegExp(`/o/${org}/people$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.people.title'));

  // A team for the import.
  await page.getByRole('link', { name: t('app.people.lists.title') }).click();
  const teamLabel = t('app.people.field.team');
  await page.getByRole('textbox', { name: t('app.people.lists.newIn', { list: teamLabel }) }).fill(team);
  await page.getByRole('button', { name: t('app.people.lists.addTo', { list: teamLabel }) }).click();
  await page.getByRole('button', { name: t('app.people.lists.save') }).click();
  await expect(status(t('app.people.saved'))).toBeVisible();

  // A file with a team nobody added: the check says so in that person's row, in sight on a phone too.
  await page.goto(`/o/${org}/people`);
  await page.getByRole('link', { name: t('app.people.importCsv') }).click();
  const file = page.getByLabel(t('app.people.import.file'));
  const nowhere = `Nowhere ${tag}`;
  await file.setInputFiles({
    name: 'people.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`Name;E-Mail;Team;Manager\nCy ${tag};cy.${tag}@x.example;${nowhere};\n`),
  });
  const rows = page.getByRole('table', { name: t('app.people.import.rows') });
  await page.getByRole('button', { name: t('app.people.import.check') }).click();
  const reason = rows
    .getByRole('row')
    .filter({ hasText: `cy.${tag}@x.example` })
    .getByText(t('app.people.import.issue.option', { value: nowhere }));
  await reason.scrollIntoViewIfNeeded();
  await expect(reason).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await expect(page.getByRole('button', { name: t('app.people.import.apply'), exact: true })).toBeDisabled();
  await page.getByRole('button', { name: t('app.people.import.backToColumns') }).click();
  await page.getByRole('button', { name: t('app.people.import.otherFile') }).click();

  // Two people from a file: Bo's manager is Ana, by her Email.
  await file.setInputFiles({
    name: 'people.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      `Name;E-Mail;Team;Manager\n${ana.name};${ana.email};${team};\n${bo.name};${bo.email};${team};${ana.email}\n`,
    ),
  });
  await expectChosen(page.getByRole('combobox', { name: 'E-Mail' }), { value: 'field.email' });
  await expectChosen(page.getByRole('combobox', { name: 'Manager' }), { value: 'field.manager' });
  await page.getByRole('button', { name: t('app.people.import.check') }).click();
  await expect(rows.getByText(t('app.people.import.outcome.create'), { exact: true })).toHaveCount(2);
  await page.getByRole('button', { name: t('app.people.import.apply') }).click();
  await expect(status(plural.imported)).toBeVisible();
  await page.getByRole('link', { name: t('app.people.backToList') }).click();
  await choose(page.getByRole('combobox', { name: teamLabel }), team);
  const list = page.getByRole('table', { name: t('app.people.title') });
  await expect(list.getByRole('link', { name: ana.name })).toBeVisible();
  await expect(list.getByRole('link', { name: bo.name })).toBeVisible();

  // Back, with something entered in the dialog over the list: it asks first. "Discard" leads to the list as it was.
  await page.getByRole('link', { name: t('app.people.add'), exact: true }).click();
  const person = page.getByRole('dialog', { name: t('app.people.add') });
  const theirName = person.getByRole('textbox', { name: t('app.people.name'), exact: true });
  await theirName.fill(`Dana ${tag}`);
  await expectBackAsks(page, person, t);
  await expect(theirName).toHaveValue(`Dana ${tag}`);
  // The list under it is still that team's.
  await expect(page).toHaveURL(new RegExp(`/o/${org}/people/new\\?team=[^&]+$`));
  await page.goBack();
  await person.getByRole('button', { name: t('app.discard.yes'), exact: true }).click();
  await expect(person).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/o/${org}/people\\?team=[^&]+$`));
  await expectChosen(page.getByRole('combobox', { name: teamLabel }), team);

  // A location, then Bo's week (Monday to Thursday) and location.
  await open(t('app.nav.locations'));
  await page.getByRole('button', { name: t('app.locations.add') }).click();
  const added = page.getByRole('dialog', { name: t('app.locations.add') });
  await added.getByRole('textbox', { name: t('app.locations.name') }).fill(berlin);
  // This dialog has no address of its own, and Back asks all the same.
  await expectBackAsks(page, added, t);
  await expect(added.getByRole('textbox', { name: t('app.locations.name') })).toHaveValue(berlin);
  await choose(added.getByRole('combobox', { name: t('app.start.timeZone') }), { value: 'Europe/Berlin' });
  await added.getByRole('button', { name: t('app.locations.addButton'), exact: true }).click();
  await expect(status(t('app.locations.added', { name: berlin }))).toBeVisible();

  await page.goto(`/o/${org}/people`);
  await page.getByRole('searchbox', { name: t('app.people.search') }).fill(bo.name);
  // The search asks a moment later, and its answer moves the rows: a click before it can miss.
  await expect(list.getByRole('link')).toHaveText([bo.name]);
  await page.getByRole('link', { name: bo.name }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(bo.name);
  await page.getByRole('button', { name: t('app.people.changeWeek') }).click();
  const week = page.getByRole('dialog', { name: t('app.people.weekOf', { name: bo.name }) });
  await week.getByRole('checkbox', { name: t('app.people.locationWeek') }).uncheck();
  const friday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(Date.UTC(2024, 0, 5));
  await week
    .getByRole('group', { name: friday })
    .getByRole('button', { name: t('app.calendars.removeHours') })
    .click();
  await week.getByRole('button', { name: t('app.people.save'), exact: true }).click();
  await expect(status(t('app.people.weekSaved'))).toBeVisible();
  await page.getByRole('button', { name: t('app.people.edit'), exact: true }).click();
  const details = page.getByRole('dialog', { name: t('app.editNamed', { name: bo.name }) });
  await choose(details.getByRole('combobox', { name: t('app.people.field.location') }), berlin);
  await details.getByRole('button', { name: t('app.people.save'), exact: true }).click();
  await expect(status(t('app.people.saved'))).toBeVisible();

  // Back to the list as it was: still the one searched for, whose name isn't in the address.
  await page.getByRole('link', { name: t('app.people.backToList') }).click();
  await expect(page.getByRole('searchbox', { name: t('app.people.search') })).toHaveValue(bo.name);
  await expect(list.getByRole('link')).toHaveText([bo.name]);
  await expect(page).toHaveURL(new RegExp(`/o/${org}/people$`));

  await page.goto(`/o/${org}/people`);
  await choose(page.getByRole('combobox', { name: t('app.people.field.location') }), berlin);
  await expect(list.getByRole('link')).toHaveCount(1);
  await expect(list.getByRole('link', { name: bo.name })).toBeVisible();

  // Ana is invited, gets the email, and the invitation is withdrawn from her page.
  await choose(page.getByRole('combobox', { name: t('app.people.field.location') }), t('app.people.filterAll'));
  await page.getByRole('searchbox', { name: t('app.people.search') }).fill(ana.name);
  await expect(list.getByRole('link')).toHaveText([ana.name]);
  await page.getByRole('checkbox', { name: t('app.people.selectOne', { name: ana.name }) }).check();
  await page.getByRole('button', { name: plural.inviteOne }).click();
  await expect(status(plural.invitedOne)).toBeVisible();
  await expect.poll(async () => (await mails(page.request, ana.email)).length, { timeout: 20_000 }).toBe(1);
  await expect(list.getByText(t('app.people.invited'), { exact: true })).toBeVisible();
  await list.getByRole('link', { name: ana.name }).click();
  const account = page.getByRole('region', { name: t('app.people.accountTitle') });
  await account.getByRole('button', { name: t('app.people.withdraw') }).click();
  await expect(account.getByRole('button', { name: t('app.people.inviteOne'), exact: true })).toBeVisible();
  await checkNoErrors(page);
});

/** Back, in a dialog with something entered: it asks, and "Keep editing" stays in it. */
async function expectBackAsks(page: Page, dialog: Locator, t: ReturnType<typeof textsOf>): Promise<void> {
  await page.goBack();
  await expect(dialog.getByRole('group', { name: t('app.discard.question') })).toBeVisible();
  await dialog.getByRole('button', { name: t('app.discard.no'), exact: true }).click();
  await expect(dialog.getByRole('group', { name: t('app.discard.question') })).toHaveCount(0);
}

/** The page shows no refusal. */
async function checkNoErrors(page: Page): Promise<void> {
  await expect(page.getByRole('alert')).toHaveCount(0);
}
