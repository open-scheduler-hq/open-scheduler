/**
 * People and Locations in the app (M10 spec §4.1, §4.2), as the organization's admin, in the organization the setup
 * made (its country and time zone set People up): a team added to the lists; two people imported from a CSV file, one
 * the other's manager; one person's working week and location changed; a location added; the list filtered by it; the
 * other invited, the email received, and the invitation withdrawn from their page. Names carry the project and the
 * retry, since the projects share the organization.
 */
import type { Page } from '@playwright/test';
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

  // Two people from a file: Bo's manager is Ana, by her Email.
  await page.goto(`/o/${org}/people`);
  await page.getByRole('link', { name: t('app.people.importCsv') }).click();
  await page.getByLabel(t('app.people.import.file')).setInputFiles({
    name: 'people.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      `Name;E-Mail;Team;Manager\n${ana.name};${ana.email};${team};\n${bo.name};${bo.email};${team};${ana.email}\n`,
    ),
  });
  await expectChosen(page.getByRole('combobox', { name: 'E-Mail' }), { value: 'field.email' });
  await expectChosen(page.getByRole('combobox', { name: 'Manager' }), { value: 'field.manager' });
  await page.getByRole('button', { name: t('app.people.import.check') }).click();
  const rows = page.getByRole('table', { name: t('app.people.import.rows') });
  await expect(rows.getByText(t('app.people.import.outcome.create'), { exact: true })).toHaveCount(2);
  await page.getByRole('button', { name: t('app.people.import.apply') }).click();
  await expect(status(plural.imported)).toBeVisible();
  await page.getByRole('link', { name: t('app.people.backToList') }).click();
  await choose(page.getByRole('combobox', { name: teamLabel }), team);
  const list = page.getByRole('table', { name: t('app.people.title') });
  await expect(list.getByRole('link', { name: ana.name })).toBeVisible();
  await expect(list.getByRole('link', { name: bo.name })).toBeVisible();

  // A location, then Bo's week (Monday to Thursday) and location.
  await open(t('app.nav.locations'));
  await page.getByRole('button', { name: t('app.locations.add') }).click();
  const added = page.getByRole('form', { name: t('app.locations.add') });
  await added.getByRole('textbox', { name: t('app.locations.name') }).fill(berlin);
  await choose(added.getByRole('combobox', { name: t('app.start.timeZone') }), { value: 'Europe/Berlin' });
  await added.getByRole('button', { name: t('app.locations.addButton'), exact: true }).click();
  await expect(status(t('app.locations.added', { name: berlin }))).toBeVisible();

  await page.goto(`/o/${org}/people`);
  await page.getByRole('searchbox', { name: t('app.people.search') }).fill(bo.name);
  // The search asks a moment later, and its answer moves the rows: a click before it can miss.
  await expect(list.getByRole('link')).toHaveText([bo.name]);
  await page.getByRole('link', { name: bo.name }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(bo.name);
  await page.getByRole('checkbox', { name: t('app.people.locationWeek') }).uncheck();
  const friday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(Date.UTC(2024, 0, 5));
  await page
    .getByRole('group', { name: friday })
    .getByRole('button', { name: t('app.calendars.removeHours') })
    .click();
  await page.getByRole('button', { name: t('app.people.saveWeek') }).click();
  await expect(status(t('app.people.weekSaved'))).toBeVisible();
  await choose(page.getByRole('combobox', { name: t('app.people.field.location') }), berlin);
  await page.getByRole('button', { name: t('app.people.save'), exact: true }).click();
  await expect(status(t('app.people.saved'))).toBeVisible();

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

/** The page shows no refusal. */
async function checkNoErrors(page: Page): Promise<void> {
  await expect(page.getByRole('alert')).toHaveCount(0);
}
