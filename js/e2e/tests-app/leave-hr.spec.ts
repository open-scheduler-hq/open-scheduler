/**
 * HR's part of Leave, by someone with only Leave's HR role (M10 spec §5.1, §1.4 items 3 and 8), in English on a desktop
 * and in German on a phone, in an organization of its own in Germany. Hanna is no organization admin. She records
 * leave for Nils, who has no account and whose manager has none either, and decides both its steps; Emma's request,
 * approved by her manager Max, waits for HR's step, which Hanna approves; her Reports show Emma's balance three days
 * lower. She edits People, which HR may, and can't make a workspace, which only an admin may. In a new organization with
 * nobody in People, the form says so and leads to adding someone.
 */
import type { Page } from '@playwright/test';
import { type Api, addDays, asPerson, every, invite, mondayIn, PEOPLE, type Person, person, signedIn } from './api';
import { choose, expectChosen, expectNoWords, setDay } from './controls';
import { expect, test } from './fixtures';
import {
  germanOrganization,
  giveRole,
  pageOf,
  productWorkspace,
  RUNS,
  said,
  startOfDay,
  type T,
  tagOf,
  workingMonday,
} from './products';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

const ZONE = 'Europe/Berlin';
const LEAVE = 'products.leave';

/** The server's texts the run reads, and numbers as the page writes them. */
const WORDS = {
  en: { vacation: 'Vacation', planned: '3', remaining: '27' },
  de: { vacation: 'Urlaub', planned: '3', remaining: '27' },
} as const;

/** The engine's words, which Leave's pages never say (M10 spec §9). */
const ENGINE = /workspace|resource|booking|quota|arbeitsbereich|ressource|buchung|kontingent/i;

interface Company {
  organization: string;
  leave: string;
  hr: Person;
  emma: Person;
  max: Person;
  people: Record<'emma' | 'max' | 'nils' | 'paula', string>;
  calendar: string;
}

/** Leave in Germany: Emma (manager Max) and Max have accounts; Nils and his manager Paula don't; Hanna is HR only. */
async function company(alice: Api, tag: string, language: Language): Promise<Company> {
  const organization = (await alice.app<{ id: string }>('POST', '/organizations', { name: `Leave HR ${tag}` })).id;
  await alice.app('PATCH', '/organization', { country: 'DE', region: 'BY', time_zone: ZONE, language }, organization);
  await alice.app('POST', `/products/${LEAVE}`, { answers: {} }, organization);
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  const { items } = await library<{
    items: { id: string; field_defs: { key: string; options: unknown[] | null }[] }[];
  }>('GET', '/resource-types?external_id=products.person');
  const type = items[0];
  if (!type) throw new Error('People has no person type');
  await library('PATCH', `/resource-types/${type.id}`, {
    field_defs: type.field_defs.map((def) =>
      def.key === 'team' ? { ...def, options: [...(def.options ?? []), { value: 'lab', label: 'Lab' }] } : def,
    ),
  });
  const locations = await library<{ items: { id: string }[] }>('GET', '/plugins/products/locations');
  const add = (name: string, fields: Record<string, unknown> = {}) =>
    library<{ id: string; calendar_id: string }>('POST', '/plugins/products/people', {
      name,
      fields: { team: 'lab', location: locations.items[0]?.id, joined: '2020-01-01', ...fields },
    });
  const paula = await add('Paula');
  const max = await add('Max');
  const emma = await add('Emma', { manager: max.id });
  const nils = await add('Nils', { manager: paula.id });
  const accounts = { emma: person(`Emma-hr-${tag}`), max: person(`Max-hr-${tag}`), hr: person(`Hanna-hr-${tag}`) };
  for (const [who, id] of [
    [accounts.emma, emma.id],
    [accounts.max, max.id],
  ] as const) {
    const user_id = await invite(alice, organization, who);
    await library('POST', `/plugins/products/people/${id}/link`, { user_id });
  }
  const leave = await productWorkspace(alice, organization, LEAVE);
  await giveRole(alice, organization, LEAVE, 'hr', await invite(alice, organization, accounts.hr), leave);
  return {
    organization,
    leave,
    ...accounts,
    people: { emma: emma.id, max: max.id, nils: nils.id, paula: paula.id },
    calendar: emma.calendar_id,
  };
}

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);

    test('Leave: someone with only the HR role records leave, approves HR’s step and reads the balance', async ({
      page,
      browser,
      baseURL,
    }, info) => {
      // The desktop's run is Chromium's; WebKit runs the phone (mobile-safari).
      test.skip(run.language === 'en' && info.project.name !== 'chromium', 'the desktop runs in Chromium');
      test.slow();
      const language: Language = run.language;
      const t: T = textsOf(language);
      const words = WORDS[language];
      const tag = tagOf(language, info);
      await signIn(page, PEOPLE.alice, t);
      const alice = await asPerson(page);
      const found = await company(alice, tag, language);
      const base = `/o/${found.organization}`;
      const monday = await workingMonday(alice, found);
      const vacationFor = (name: string) => t('app.approvals.what', { type: words.vacation, person: name });
      const approvalOf = (at: Page, name: string) =>
        at.getByRole('listitem').filter({ has: at.getByRole('heading', { name: vacationFor(name), exact: true }) });
      const speaksLeave = (at: Page) => expectNoWords(at, ENGINE);
      const hanna = await pageOf(browser, { ...run.use, baseURL }, found.hr, t);

      // Hanna records leave for Nils, for the Tuesday; he and his manager have no account: she decides both steps.
      await hanna.goto(`${base}/leave/calendar`);
      // The Team calendar has no utilization strip, so no "Utilization" button (Planning's Schedule keeps it:
      // first-run.spec.ts).
      await expect(hanna.locator('os-timeline .b-grid-row').first()).toBeVisible({ timeout: 30_000 });
      await expect(hanna.locator('os-timeline button[name="utilization"]')).toHaveJSProperty('hidden', true);
      await expect(hanna.getByRole('button', { name: t('ui.utilization.button'), exact: true })).toHaveCount(0);
      await hanna.getByRole('button', { name: t('app.leave.home.record'), exact: true }).click();
      const dialog = hanna.getByRole('dialog');
      await choose(dialog.getByLabel(t('app.leave.request.for')), 'Nils');
      await choose(dialog.getByLabel(t('app.leave.request.type')), words.vacation);
      await setDay(dialog.getByLabel(t('app.leave.request.first')), addDays(monday, 1));
      await dialog.getByRole('button', { name: t('app.leave.request.submit'), exact: true }).click();
      await expect(said(hanna, t('app.leave.home.requestedFor', { name: 'Nils' }))).toBeVisible();
      await hanna.goto(`${base}/leave/approvals`);
      const nils = approvalOf(hanna, 'Nils');
      await expect(nils).toContainText(t('app.leave.approvals.nobody'));
      await speaksLeave(hanna);
      await nils.getByRole('button', { name: t('app.approvals.approve'), exact: true }).click();
      await expect(said(hanna, vacationFor('Nils'))).toBeVisible();
      await expect(nils.locator('.decision-waiting')).toContainText('2'); // HR's own step comes back by itself
      await nils.getByRole('button', { name: t('app.approvals.approve'), exact: true }).click();
      await expect(hanna.getByText(t('app.approvals.none'))).toBeVisible();

      // Emma asks for Monday to Wednesday; Max, her manager, approves; HR's step waits for Hanna, who approves.
      const emma = await signedIn(found.emma);
      const types = await every<{ id: string; name: string }>(
        emma,
        `/booking-types?workspace_id=${found.leave}&limit=100`,
        found.organization,
      );
      const vacation = types.find((each) => each.name === words.vacation);
      if (!vacation) throw new Error('Leave has no vacation');
      const asked = await emma.library<{ id: string; status: string }>(
        'POST',
        '/bookings',
        {
          booking_type_id: vacation.id,
          start: startOfDay(monday, ZONE),
          end: startOfDay(addDays(monday, 3), ZONE),
          resources: [{ resource_id: found.people.emma }],
        },
        found.organization,
      );
      expect(asked.status).toBe('requested');
      const max = await signedIn(found.max);
      await max.library('POST', `/bookings/${asked.id}/approve`, {}, found.organization);
      await hanna.reload();
      const request = approvalOf(hanna, 'Emma');
      await expect(request.locator('.decision-waiting')).toContainText('2');
      await request.getByRole('button', { name: t('app.approvals.approve'), exact: true }).click();
      await expect(said(hanna, vacationFor('Emma'))).toBeVisible();
      await expect(hanna.getByText(t('app.approvals.none'))).toBeVisible();
      const decided = await emma.library<{ status: string }>(
        'GET',
        `/bookings/${asked.id}`,
        undefined,
        found.organization,
      );
      expect(decided.status).toBe('confirmed');

      // Her Reports: Emma's three days are planned, her balance is three days lower.
      await hanna.goto(`${base}/leave/reports`);
      await choose(hanna.getByLabel(t('app.leave.reports.year')), monday.slice(0, 4));
      const row = hanna.getByRole('row').filter({ has: hanna.getByRole('link', { name: 'Emma', exact: true }) });
      await expect(row.locator(`[data-label="${t('app.leave.reports.planned')}"]`)).toHaveText(words.planned);
      await expect(row.locator(`[data-label="${t('app.leave.reports.remaining')}"]`)).toHaveText(words.remaining);
      await speaksLeave(hanna);

      // HR edits People without being an organization admin, and makes no workspace.
      await hanna.goto(`${base}/people/${found.people.nils}`);
      await expect(hanna.getByRole('heading', { level: 1 })).toHaveText('Nils');
      await hanna.getByRole('button', { name: t('app.people.edit'), exact: true }).click();
      const details = hanna.getByRole('dialog', { name: t('app.editNamed', { name: 'Nils' }) });
      await details.getByRole('textbox', { name: t('app.people.name'), exact: true }).fill('Nils Berger');
      await details.getByRole('button', { name: t('app.people.save'), exact: true }).click();
      await expect(said(hanna, t('app.people.saved'))).toBeVisible();
      await expect(hanna.getByRole('heading', { level: 1 })).toHaveText('Nils Berger');
      const hr = await asPerson(hanna);
      const refused = await hr.libraryResponse(
        'POST',
        '/workspaces',
        { name: 'Mine', time_zone: ZONE },
        found.organization,
      );
      expect(refused.status()).toBe(403);
      await expect(hanna.getByRole('alert')).toHaveCount(0);

      await emma.request.dispose();
      await max.request.dispose();
      await hanna.context().close();
    });

    test('Leave: with nobody in People, the form leads to adding someone, whose leave is then recorded', async ({
      page,
    }, info) => {
      test.skip(run.language === 'en' && info.project.name !== 'chromium', 'the desktop runs in Chromium');
      const t: T = textsOf(run.language);
      await signIn(page, PEOPLE.alice, t);
      const alice = await asPerson(page);
      const name = `Leave empty ${tagOf(run.language, info)}`;
      const organization = await germanOrganization(alice, name, run.language, ZONE);
      await alice.app('POST', `/products/${LEAVE}`, { answers: {} }, organization);

      await page.goto(`/o/${organization}/leave`);
      const record = page.getByRole('button', { name: t('app.leave.home.record'), exact: true });
      const dialog = page.getByRole('dialog');
      await record.click();
      await expect(dialog).toContainText(t('app.leave.request.nobody'));
      await expect(dialog.getByLabel(t('app.leave.request.for'))).toHaveCount(0);
      const add = dialog.getByRole('link', { name: t('app.people.add'), exact: true });
      await expect(add).toBeFocused();
      await add.click();
      const adding = page.getByRole('dialog', { name: t('app.people.new.title') });
      await adding.getByRole('textbox', { name: t('app.people.name'), exact: true }).fill('Nora Vogt');
      await adding.getByRole('button', { name: t('app.people.new.add'), exact: true }).click();
      // On the list, which has the focus on the new row and says how to get to the person's page.
      await expect(page).toHaveURL(new RegExp(`/o/${organization}/people$`));
      await expect(page.locator('[data-row]').filter({ hasText: 'Nora Vogt' }).locator(':focus')).toBeVisible();
      await page.getByRole('link', { name: t('app.people.new.open') }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Nora Vogt');

      await page.goto(`/o/${organization}/leave`);
      await record.click();
      const who = dialog.getByLabel(t('app.leave.request.for'));
      await expectChosen(who, t('app.leave.request.choose'));
      // The form is as wide as its dialog lets it be: no empty strip beside the fields.
      const [form, body] = await dialog.evaluate((element) => {
        const inside = element.querySelector('.dialog-body') as HTMLElement;
        const { paddingLeft, paddingRight } = getComputedStyle(inside);
        const room = inside.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight);
        return [inside.firstElementChild?.getBoundingClientRect().width ?? 0, room];
      });
      expect(Math.abs((form ?? 0) - (body ?? 0))).toBeLessThan(1);
      // With the person's picture in it, the field is as high as without one.
      const field = who.locator('xpath=ancestor::*[contains(@class, "MuiOutlinedInput-root")][1]');
      const high = async () => (await field.boundingBox())?.height;
      const empty = await high();
      await choose(who, 'Nora Vogt');
      expect(await high()).toBe(empty);
      await setDay(dialog.getByLabel(t('app.leave.request.first')), mondayIn(5));
      await dialog.getByRole('button', { name: t('app.leave.request.submit'), exact: true }).click();
      await expect(said(page, t('app.leave.home.requestedFor', { name: 'Nora Vogt' }))).toBeVisible();
    });
  });
}
