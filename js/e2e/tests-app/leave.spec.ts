/**
 * Leave management (M10 spec §5), in an organization of its own in Germany: an employee asks for Monday to Wednesday
 * midday; their manager approves, seeing who else is away; HR approves; Reports show it and its file downloads. HR
 * records leave for someone without an account, whose manager has none either, so HR decides both steps; and sick leave,
 * which a colleague sees as "Away". A second test changes the settings and a person's allowance on the real server.
 */
import { readFileSync } from 'node:fs';
import type { Browser, Page } from '@playwright/test';
import { type Api, addDays, asPerson, invite, mondayIn, PEOPLE, type Person, person } from './api';
import { expect, test, watch } from './fixtures';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

type T = ReturnType<typeof textsOf>;

/** The server's texts, and those with a plural, which `textsOf` doesn't fill. */
const WORDS: Record<Language, Record<'vacation' | 'sick' | 'days' | 'left' | 'half' | 'away', string>> = {
  en: { vacation: 'Vacation', sick: 'Sick leave', days: '2.5 working days', left: '27.5', half: '2.5', away: 'Away' },
  de: { vacation: 'Urlaub', sick: 'Krankheit', days: '2,5 Arbeitstage', left: '27,5', half: '2,5', away: 'Abwesend' },
};

interface Company {
  organization: string;
  emma: Person;
  max: Person;
  /** By first name: their id in People. */
  people: Record<'emma' | 'max' | 'nils' | 'paula', string>;
  /** Emma's calendar, for a week without public holidays. */
  calendar: string;
}

/** An organization with Leave: Emma and Max have accounts, Nils and his manager Paula don't; one team. */
async function company(alice: Api, tag: string, language: Language): Promise<Company> {
  const organization = (await alice.app<{ id: string }>('POST', '/organizations', { name: `Leave ${tag}` })).id;
  await alice.app(
    'PATCH',
    '/organization',
    { country: 'DE', region: 'BY', time_zone: 'Europe/Berlin', language },
    organization,
  );
  await alice.app('POST', '/products/products.leave', { answers: {} }, organization);
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  const { items } = await library<{
    items: { id: string; field_defs: { key: string; options: unknown[] | null }[] }[];
  }>('GET', '/resource-types?external_id=products.person');
  const type = items[0];
  if (!type) throw new Error('People has no person type');
  const field_defs = type.field_defs.map((def) =>
    def.key === 'team' ? { ...def, options: [...(def.options ?? []), { value: 'lab', label: 'Lab' }] } : def,
  );
  await library('PATCH', `/resource-types/${type.id}`, { field_defs });
  const locations = await library<{ items: { id: string }[] }>('GET', '/plugins/products/locations');
  const add = async (name: string, fields: Record<string, unknown> = {}) =>
    library<{ id: string; calendar_id: string }>('POST', '/plugins/products/people', {
      name,
      fields: { team: 'lab', location: locations.items[0]?.id, joined: '2020-01-01', ...fields },
    });
  const paula = await add('Paula');
  const max = await add('Max');
  const emma = await add('Emma', { manager: max.id });
  const nils = await add('Nils', { manager: paula.id });
  const accounts = { emma: person(`Emma-${tag}`), max: person(`Max-${tag}`) };
  for (const [who, id] of [
    [accounts.emma, emma.id],
    [accounts.max, max.id],
  ] as const) {
    const user_id = await invite(alice, organization, who);
    await library('POST', `/plugins/products/people/${id}/link`, { user_id });
  }
  return {
    organization,
    ...accounts,
    people: { emma: emma.id, max: max.id, nils: nils.id, paula: paula.id },
    calendar: emma.calendar_id,
  };
}

/** A Monday whose week has five working days, within one year. */
async function workingMonday(alice: Api, found: Company): Promise<string> {
  for (let week = 3; week < 30; week += 1) {
    const monday = mondayIn(week);
    if (monday.slice(0, 4) !== addDays(monday, 4).slice(0, 4)) continue;
    const { working } = await alice.library<{ working: { start: string }[] }>(
      'GET',
      `/calendars/${found.calendar}/working-time?from=${monday}T00:00:00Z&to=${addDays(monday, 5)}T00:00:00Z`,
      undefined,
      found.organization,
    );
    if (new Set(working.map((interval) => interval.start.slice(0, 10))).size === 5) return monday;
  }
  throw new Error('no week without a public holiday');
}

/** Another person's browser, signed in. */
async function pageOf(browser: Browser, from: Page, who: Person, t: T, locale?: string): Promise<Page> {
  const context = await browser.newContext({ locale, viewport: from.viewportSize() ?? undefined });
  const page = await context.newPage();
  await watch(page);
  await signIn(page, who, t);
  return page;
}

const status = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text });
/** What a product's page says, without the engine's words (M10 spec §9). */
const ENGINE = /workspace|resource|booking|quota|arbeitsbereich|ressource|buchung|kontingent/i;
async function speaksLeave(page: Page): Promise<void> {
  await expect(page.getByRole('main')).not.toContainText(ENGINE);
}

test('Leave: asked for, approved by the manager and HR, reported; sick leave a colleague sees as away', async ({
  page,
  browser,
  locale,
}, info) => {
  test.slow();
  const language: Language = locale?.startsWith('de') ? 'de' : 'en';
  const t = textsOf(language);
  const words = WORDS[language];
  const tag = `${info.project.name}${info.retry}`;
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const found = await company(alice, tag, language);
  const base = `/o/${found.organization}`;
  const monday = await workingMonday(alice, found);
  const wednesday = addDays(monday, 2);
  const vacationFor = (name: string) => t('app.approvals.what', { type: words.vacation, person: name });
  const approvalOf = (at: Page, name: string) =>
    at.getByRole('listitem').filter({ has: at.getByRole('heading', { name: vacationFor(name), exact: true }) });

  // HR records leave for Nils, for the Tuesday; he and his manager have no account, so HR decides both steps.
  await page.goto(`${base}/leave/calendar`);
  await page.getByRole('button', { name: t('app.leave.home.record'), exact: true }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel(t('app.leave.request.for')).selectOption({ label: 'Nils' });
  await dialog.getByLabel(t('app.leave.request.type')).selectOption({ label: words.vacation });
  await dialog.getByLabel(t('app.leave.request.first')).fill(addDays(monday, 1));
  await dialog.getByRole('button', { name: t('app.leave.request.submit'), exact: true }).click();
  await expect(status(page, t('app.leave.home.requestedFor', { name: 'Nils' }))).toBeVisible();
  await page.goto(`${base}/leave/approvals`);
  const nils = approvalOf(page, 'Nils');
  await expect(nils).toContainText(t('app.leave.approvals.nobody'));
  await nils.getByRole('button', { name: t('app.approvals.approve'), exact: true }).click();
  await expect(status(page, vacationFor('Nils'))).toBeVisible();
  await expect(nils.locator('.decision-waiting')).toContainText('2'); // HR's own step comes back by itself
  await nils.getByRole('button', { name: t('app.approvals.approve'), exact: true }).click();
  await expect(page.getByText(t('app.approvals.none'))).toBeVisible();

  // Emma asks for Monday to Wednesday midday.
  const emma = await pageOf(browser, page, found.emma, t, locale);
  await emma.goto(`${base}/leave`);
  await emma.getByRole('button', { name: t('app.leave.home.request'), exact: true }).click();
  dialog = emma.getByRole('dialog');
  await dialog.getByLabel(t('app.leave.request.type')).selectOption({ label: words.vacation });
  await dialog.getByLabel(t('app.leave.request.first')).fill(monday);
  await dialog.getByLabel(t('app.leave.request.last')).fill(wednesday);
  await dialog.getByLabel(t('app.leave.request.lastPart')).selectOption('am');
  await expect(dialog.getByText(words.days, { exact: true })).toBeVisible();
  await expect(dialog.getByRole('status')).toContainText(words.left);
  await dialog.getByRole('button', { name: t('app.leave.request.submit'), exact: true }).click();
  await expect(status(emma, t('app.leave.home.requested'))).toBeVisible();
  await expect(emma.getByRole('list', { name: t('app.leave.home.upcoming') })).toContainText(words.vacation);
  await speaksLeave(emma);

  // Max, her manager, sees that Nils is away then, and approves; then HR does.
  const max = await pageOf(browser, page, found.max, t, locale);
  await max.goto(`${base}/leave/approvals`);
  const request = approvalOf(max, 'Emma');
  await expect(request.getByRole('list', { name: t('app.leave.approvals.also') })).toContainText('Nils');
  await speaksLeave(max);
  // On a phone, the bar's names are read whole.
  for (const link of await max.locator('.phone-bar a').all()) {
    expect(await link.evaluate((item) => item.scrollWidth <= item.clientWidth)).toBe(true);
  }
  await request.getByRole('button', { name: t('app.approvals.approve'), exact: true }).click();
  await expect(status(max, vacationFor('Emma'))).toBeVisible();
  await expect(max.getByText(t('app.approvals.none'))).toBeVisible();
  await page.goto(`${base}/leave/approvals`);
  await approvalOf(page, 'Emma')
    .getByRole('button', { name: t('app.approvals.approve'), exact: true })
    .click();
  await expect(page.getByText(t('app.approvals.none'))).toBeVisible();
  await emma.reload();
  await expect(emma.getByRole('list', { name: t('app.leave.home.upcoming') })).toContainText(t('app.status.confirmed'));

  // Reports, in the leave year the week is in, and the file of it.
  await page.goto(`${base}/leave/reports`);
  await page.getByLabel(t('app.leave.reports.year')).selectOption({ label: monday.slice(0, 4) });
  const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Emma', exact: true }) });
  await expect(row.locator(`[data-label="${t('app.leave.reports.planned')}"]`)).toHaveText(words.half);
  await expect(row.locator(`[data-label="${t('app.leave.reports.remaining')}"]`)).toHaveText(words.left);
  await speaksLeave(page);
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: t('app.leave.reports.export') }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(`leave-${monday.slice(0, 4)}-01-01.csv`);
  const lines = readFileSync(await download.path(), 'utf8').split('\r\n');
  expect(lines[0]).toContain(t('app.leave.reports.allowance'));
  expect(lines.find((line) => line.startsWith('Emma'))).toContain(words.left);

  // Sick leave for Nils today: Emma sees that he's away, not why.
  await page.goto(`${base}/leave/calendar`);
  await page.getByRole('button', { name: t('app.leave.home.record'), exact: true }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel(t('app.leave.request.for')).selectOption({ label: 'Nils' });
  await dialog.getByLabel(t('app.leave.request.type')).selectOption({ label: words.sick });
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
  await dialog.getByLabel(t('app.leave.request.first')).fill(today);
  await dialog.getByRole('button', { name: t('app.save'), exact: true }).click();
  await expect(status(page, t('app.leave.home.recordedFor', { name: 'Nils' }))).toBeVisible();
  const off = (at: Page) => at.getByRole('list', { name: t('app.leave.calendar.today') });
  await expect(off(page)).toContainText(`Nils, ${words.sick}`);
  await emma.goto(`${base}/leave/calendar`);
  await expect(off(emma)).toHaveText(`Nils, ${words.away}`);
  await expect(emma.getByText(words.sick)).toHaveCount(0);
  await emma.context().close();
  await max.context().close();
});

test('Leave’s settings and a person’s allowances', async ({ page, locale }, info) => {
  test.slow();
  const language: Language = locale?.startsWith('de') ? 'de' : 'en';
  const t = textsOf(language);
  const words = WORDS[language];
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const found = await company(alice, `settings-${info.project.name}${info.retry}`, language);
  const base = `/o/${found.organization}`;
  const section = (key: string) => page.getByRole('region', { name: t(key), exact: true });
  const save = (key: string) =>
    section(key)
      .getByRole('button', { name: t('app.save'), exact: true })
      .click();
  const saved = (key: string) => expect(section(key).getByRole('status').first()).toHaveText(t('app.admin.saved'));

  await page.goto(`${base}/leave/settings`);
  // A leave type of their own, then its name.
  const types = section('app.leave.settings.types');
  await types.getByRole('button', { name: t('app.leave.settings.add') }).click();
  await types.getByLabel(t('app.leave.settings.name'), { exact: true }).fill('Sabbatical');
  await types.getByRole('button', { name: t('app.leave.settings.addButton'), exact: true }).click();
  await expect(types.getByRole('heading', { name: 'Sabbatical' })).toBeVisible();
  await types.getByRole('button', { name: t('app.leave.settings.editType', { name: 'Sabbatical' }) }).click();
  await types.getByLabel(t('app.leave.settings.name'), { exact: true }).fill('Long break');
  await types.getByLabel(t('app.leave.settings.fact.private')).check();
  await save('app.leave.settings.types');
  await expect(types.getByRole('heading', { name: 'Long break' })).toBeVisible();

  // Only the manager approves; more of a team may be away.
  await section('app.leave.settings.approval').getByLabel(t('app.leave.settings.hrStep')).uncheck();
  await save('app.leave.settings.approval');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: t('app.leave.settings.hrOffConfirm') })
    .click();
  await saved('app.leave.settings.approval');
  await section('app.leave.settings.maxAway').getByLabel(t('app.leave.settings.maxAwayPeople')).fill('3');
  await save('app.leave.settings.maxAway');
  await saved('app.leave.settings.maxAway');

  // The location's allowance, the days a week and the carry-over.
  await section('app.leave.settings.allowances').getByRole('spinbutton').first().fill('32');
  await save('app.leave.settings.allowances');
  await saved('app.leave.settings.allowances');
  await section('app.leave.settings.year').getByLabel(t('app.leave.settings.carryMax')).fill('10');
  await save('app.leave.settings.year');
  await saved('app.leave.settings.year');

  // A blocked period for the team.
  const blocked = section('app.leave.settings.blocked');
  await blocked.getByRole('button', { name: t('app.leave.settings.blockedAdd') }).click();
  await blocked.getByLabel(t('app.blocked.name'), { exact: true }).fill('Inventory');
  await blocked.getByLabel(t('app.blocked.firstDay')).fill(mondayIn(40));
  await blocked.getByLabel(t('app.blocked.lastDay')).fill(addDays(mondayIn(40), 4));
  await blocked.getByLabel(t('app.leave.words.app.blocked.chosenEntries')).check();
  await blocked.getByLabel('Lab', { exact: true }).check();
  await blocked.getByRole('button', { name: t('app.leave.settings.addButton'), exact: true }).click();
  await expect(blocked.getByRole('heading', { name: 'Inventory' })).toBeVisible();
  await speaksLeave(page);

  // All of it is what a new visit reads.
  await page.reload();
  await expect(section('app.leave.settings.approval').getByLabel(t('app.leave.settings.hrStep'))).not.toBeChecked();
  await expect(section('app.leave.settings.maxAway').getByRole('spinbutton')).toHaveValue('3');
  await expect(section('app.leave.settings.allowances').getByRole('spinbutton').first()).toHaveValue('32');
  await expect(section('app.leave.settings.year').getByLabel(t('app.leave.settings.carryMax'))).toHaveValue('10');

  // Emma's page: the location's change is given now, once; then an allowance of her own.
  await page.goto(`${base}/people/${found.people.emma}`);
  const allowances = section('app.leave.allowances.title');
  await allowances.getByRole('button', { name: t('app.leave.allowances.giveNow') }).click();
  await allowances.getByRole('button', { name: t('app.leave.allowances.addButton'), exact: true }).click();
  await expect(allowances.getByText('+2', { exact: true })).toBeVisible();
  await expect(allowances.getByRole('button', { name: t('app.leave.allowances.giveNow') })).toHaveCount(0);
  await allowances.getByRole('button', { name: t('app.leave.allowances.set') }).click();
  await allowances.getByLabel(t('app.leave.allowances.amount'), { exact: true }).fill('28');
  await allowances.getByRole('button', { name: t('app.save'), exact: true }).click();
  await expect(allowances.getByText(t('app.leave.allowances.own', { amount: 28 }))).toBeVisible();
  await expect(allowances).toContainText(words.vacation);
  await expect(page.getByRole('alert')).toHaveCount(0);
});
