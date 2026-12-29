/**
 * A limit per group (M8 spec §14.9), in English on a desktop and in German on a phone. Alice gives the loan items of
 * Equipment a limit of two hours a week for a group in the category's Settings, found by its name, and another group
 * one of its own in a dialog; both show. One member of the first group has booked those two hours, so the other's
 * booking of another item is refused, in words that name the group, while someone in no group books it. The quota's
 * own page in Advanced says which groups it covers, how much of each one's hours is used, and that computing again
 * uses today's members.
 */
import { asPerson, invite, PEOPLE, person } from './api';
import { choose, expectNoWords } from './controls';
import { expect, test } from './fixtures';
import { germanOrganization, lead, pageOf, RUNS, said, tagOf } from './products';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

const EQUIPMENT = 'products.equipment';
const ALL_DAY = [{ start: '00:00', end: '24:00' }];
const WEEK = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, ALL_DAY]));
const HOUR = 3_600_000;

/** Where it is between 6:00 and 21:00 now: a booking of the next hours is in this week there. */
function dayZone(): string {
  const hour = (zone: string) =>
    Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  const found = ['Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo'].find(
    (zone) => hour(zone) >= 6 && hour(zone) < 21,
  );
  if (!found) throw new Error('it is night everywhere');
  return found;
}

const WORDS = {
  en: { group: 'Optics lab', other: 'Chemistry', booked: 'Camera', wanted: 'Tripod' },
  de: { group: 'Optiklabor', other: 'Chemie', booked: 'Kamera', wanted: 'Stativ' },
} as const;

/** The engine's words, which Equipment's pages never say (M10 spec §9). */
const ENGINE = /workspace|resource|arbeitsbereich|ressource|buchungstyp|buchungsart/i;

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);

    test('a group’s members share its hours, and a refusal names the group', async ({
      page,
      browser,
      baseURL,
    }, info) => {
      test.setTimeout(180_000);
      const language: Language = run.language;
      const t = textsOf(language);
      const words = WORDS[language];
      const tag = tagOf(language, info);
      await signIn(page, PEOPLE.alice, t);
      const alice = await asPerson(page);

      const organization = await germanOrganization(alice, `Groups ${tag}`, language, dayZone());
      const library = <R>(method: string, path: string, body?: unknown) =>
        alice.library<R>(method, path, body, organization);
      await alice.app('POST', `/products/${EQUIPMENT}`, { answers: {} }, organization);
      const equipment = await library<{
        workspace_id: string;
        categories: { resource_type_id: string; booking_type_id: string; preset: string }[];
      }>('GET', '/plugins/products/equipment');
      const { calendar_id } = await library<{ calendar_id: string }>('PUT', '/plugins/products/equipment/hours', {
        weeks: [{ days: WEEK }],
      });
      await library('PATCH', `/calendars/${calendar_id}`, { holidays: [] });
      const loan = equipment.categories.find((category) => category.preset === 'loan');
      if (!loan) throw new Error('Equipment has no loan category');
      const nodes = await library<{ id: string; parent_id: string | null; resource_id: string | null }[]>(
        'GET',
        `/workspaces/${equipment.workspace_id}/nodes`,
      );
      const site = nodes.find((node) => node.parent_id === null && node.resource_id === null);
      const item = async (name: string) =>
        (
          await library<{ id: string }>('POST', '/plugins/products/equipment/items', {
            category_id: loan.resource_type_id,
            name,
            parent_id: site?.id ?? null,
          })
        ).id;
      const [booked, wanted] = [await item(words.booked), await item(words.wanted)];

      const [ben, dana, eve] = [person(`Ben-${tag}`), person(`Dana-${tag}`), person(`Eve-${tag}`)];
      const benId = await invite(alice, organization, ben);
      const danaId = await invite(alice, organization, dana);
      await invite(alice, organization, eve);
      const group = await alice.app<{ id: string }>(
        'POST',
        '/organization/groups',
        { name: words.group },
        organization,
      );
      await alice.app('POST', '/organization/groups', { name: words.other }, organization);
      await alice.app('PUT', `/organization/groups/${group.id}/members`, { user_ids: [benId, danaId] }, organization);

      // Alice sets the limit in the category's Settings.
      await page.goto(`/o/${organization}/equipment/settings?category=${loan.resource_type_id}`);
      const limit = page.getByRole('region', { name: t('app.equipment.settings.perGroup'), exact: true });
      const groups = limit.getByRole('combobox', { name: t('app.quotas.groups'), exact: true });
      await groups.fill(words.group.slice(0, 4));
      await page.getByRole('option', { name: words.group, exact: true }).click();
      await limit.getByLabel(t('app.equipment.settings.perGroupHours'), { exact: true }).fill('2');
      await limit.getByRole('button', { name: t('app.save'), exact: true }).click();
      await expect(said(limit, t('app.admin.saved'))).toBeVisible();
      await expectNoWords(page, ENGINE);
      await page.reload();
      await expect(limit.locator('[data-chip]')).toHaveText([words.group]);
      await expect(limit.getByLabel(t('app.equipment.settings.perGroupHours'), { exact: true })).toHaveValue('2');

      // Another group gets hours of its own, beside them.
      const hours = t('app.equipment.settings.perGroupHours');
      await limit.getByRole('button', { name: t('app.equipment.settings.addGroupLimit'), exact: true }).click();
      const another = page.getByRole('dialog', { name: t('app.equipment.settings.anotherGroupLimit'), exact: true });
      await another.getByRole('combobox', { name: t('app.quotas.groups'), exact: true }).fill(words.other.slice(0, 4));
      await page.getByRole('option', { name: words.other, exact: true }).click();
      await another.getByLabel(hours, { exact: true }).fill('5');
      await another.getByRole('button', { name: t('app.save'), exact: true }).click();
      await expect(another).toHaveCount(0);
      await expect(said(limit, t('app.admin.saved'))).toBeVisible();
      for (const [at, of, value] of [
        [1, words.group, '2'],
        [2, words.other, '5'],
      ] as const) {
        const name = `${t('app.equipment.settings.perGroup')} ${at}`;
        const form = limit.getByRole('form', { name, exact: true });
        await expect(form.locator('[data-chip]')).toHaveText([of]);
        await expect(form.getByLabel(hours, { exact: true })).toHaveValue(value);
      }

      // Ben's two hours fill the group's week.
      const start = Math.ceil(Date.now() / HOUR) * HOUR;
      await library('POST', '/bookings', {
        booking_type_id: loan.booking_type_id,
        start: new Date(start).toISOString(),
        end: new Date(start + 2 * HOUR).toISOString(),
        resources: [{ resource_id: booked }],
        booked_for: benId,
      });

      // Dana, in the same group, is refused another item, and reads which group is full.
      const book = async (who: typeof dana) => {
        const theirs = await pageOf(browser, { ...run.use, baseURL }, who, t);
        await theirs.goto(`/o/${organization}/r/${wanted}`);
        await theirs.getByRole('button', { name: t('app.equipment.item.book'), exact: true }).click();
        const dialog = theirs.getByRole('dialog', { name: t('app.equipment.book.title', { name: words.wanted }) });
        await expect(dialog.getByRole('status').first()).not.toContainText(lead(t, 'app.equipment.book.checking'));
        return dialog;
      };
      const full = { en: `for the group ${words.group}`, de: `für die Gruppe ${words.group}` }[language];
      const refused = await book(dana);
      await expect(refused).toContainText(full);
      await expect(refused).not.toContainText(ben.name);
      await refused.page().context().close();

      // Eve is in no group: the limit isn't hers.
      const free = await book(eve);
      await expect(free).not.toContainText(words.group);
      await free.getByRole('button', { name: t('app.equipment.book.submit'), exact: true }).click();
      await expect(free).toHaveCount(0);
      await free.page().context().close();

      // The quota's page in Advanced.
      const quotas = await library<{ items: { id: string; name: string; group_ids: string[] }[] }>(
        'GET',
        `/quotas?workspace_id=${equipment.workspace_id}`,
      );
      const quota = quotas.items.find((found) => found.group_ids.includes(group.id));
      if (!quota) throw new Error('no quota per group');
      await page.goto(`/o/${organization}/admin/advanced/workspaces/${equipment.workspace_id}/quotas/${quota.id}`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(quota.name);
      const facts = page.locator('main dl').first();
      await expect(facts).toContainText(t('app.quotas.per.group'));
      await expect(facts.locator(`dt:text-is("${t('app.quotas.groups')}") + dd`)).toHaveText(words.group);
      const balance = page
        .getByRole('table', { name: t('app.quotas.balances'), exact: true })
        .getByRole('row')
        .filter({ hasText: words.group });
      await expect(balance).toHaveCount(1);
      const cell = (key: 'allowance' | 'used' | 'requested' | 'remaining') =>
        balance.locator(`[data-label="${t(`app.quotas.balance.${key}`)}"]`);
      await expect(cell('allowance')).toHaveText('2');
      await expect(cell('used')).toHaveText('2');
      await expect(cell('requested')).toHaveText('0');
      await expect(cell('remaining')).toHaveText('0');
      const again = page.getByRole('form', { name: t('app.recompute.title'), exact: true });
      await expect(again).toContainText(t('app.recompute.hintGroups'));
      await choose(again.getByLabel(t('app.quotas.subject'), { exact: true }), t('app.recompute.one.group'));
      await choose(again.getByLabel(t('app.grants.group'), { exact: true }), words.group);
      await again.getByRole('button', { name: t('app.recompute.run'), exact: true }).click();
      await expect(
        page
          .getByRole('status')
          .filter({ hasText: lead(t, 'app.recompute.done') })
          .first(),
      ).toBeVisible();
      await expect(page.getByRole('alert')).toHaveCount(0);
    });
  });
}
