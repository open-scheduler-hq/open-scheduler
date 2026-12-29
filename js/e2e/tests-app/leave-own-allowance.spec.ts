/**
 * An allowance of its own for a leave type (M10 spec §5.2, §5.3), in English on a desktop and in German on a phone, in
 * an organization of its own. Alice has three days of Training booked, which counts against nothing. She gives it an
 * allowance of five days: Settings says first what that does; then the types' list, the allowances, My leave, the
 * request form and Reports have both. No other allowance's name is taken for it. Moved to the vacation allowance, the
 * days count there, and Training's own is deleted, which Settings says before it happens, and once more when a day is
 * booked while she reads it.
 */
import type { Page } from '@playwright/test';
import { addDays, asPerson, every, PEOPLE } from './api';
import { choicesOf, choose, expectNoWords, setDay } from './controls';
import { expect, test } from './fixtures';
import {
  lead,
  leaveOrganization,
  productWorkspace,
  RUNS,
  said,
  startOfDay,
  type T,
  tagOf,
  workingMonday,
} from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const ZONE = 'Europe/Berlin';
/** The engine's words, which Leave's pages never say (M10 spec §9). */
const ENGINE = /workspace|resource|booking|quota|arbeitsbereich|ressource|buchung|kontingent/i;

const WORDS = {
  en: { days: '3 days', more: '4 days', left: '1 day' },
  de: { days: '3 Tage', more: '4 Tage', left: '1 Tag' },
} as const;

async function typeDialog(page: Page, t: T, name: string) {
  await page.getByRole('button', { name: t('app.leave.settings.editType', { name }), exact: true }).click();
  return page.getByRole('dialog', { name: t('app.leave.settings.editType', { name }) });
}

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);

    test('Leave: a leave type gets an allowance of its own, and gives it up again', async ({ page }, info) => {
      test.skip(run.language === 'en' && info.project.name !== 'chromium', 'the desktop runs in Chromium');
      test.slow();
      const t: T = textsOf(run.language);
      const words = WORDS[run.language];
      const organization = await leaveOrganization(`Own allowance ${tagOf(run.language, info)}`, run.language);
      const base = `/o/${organization}`;
      await signIn(page, PEOPLE.alice, t);
      const alice = await asPerson(page);
      const leave = await productWorkspace(alice, organization, 'products.leave');
      const [person] = await every<{ id: string; calendar_id: string }>(
        alice,
        '/plugins/products/people',
        organization,
      );
      const types = await every<{ id: string; name: string; external_id: string | null }>(
        alice,
        `/booking-types?workspace_id=${leave}&limit=100`,
        organization,
      );
      const training = types.find((type) => type.external_id === 'products.leave.training');
      const [vacationDays] = await every<{ name: string }>(alice, `/quotas?workspace_id=${leave}`, organization);
      if (!person || !training || !vacationDays) throw new Error('Leave isn’t as it was made');
      const monday = await workingMonday(alice, { organization, calendar: person.calendar_id });
      const book = (from: string, days: number) =>
        alice.library<{ id: string }>(
          'POST',
          '/bookings',
          {
            booking_type_id: training.id,
            start: startOfDay(from, ZONE),
            end: startOfDay(addDays(from, days), ZONE),
            resources: [{ resource_id: person.id }],
          },
          organization,
        );
      const booked = await book(monday, 3);
      const row = page.locator(`[data-row="${training.id}"]`);
      const counts = (dialog: ReturnType<Page['getByRole']>) =>
        dialog.getByLabel(t('app.leave.settings.counts'), { exact: true });
      const question = page.getByRole('dialog', { name: t('app.leave.settings.countsTitle', { name: training.name }) });

      // An allowance of its own: what it does is said first, and "Cancel" leaves everything as it was.
      await page.goto(`${base}/leave/settings`);
      let dialog = await typeDialog(page, t, training.name);
      expect(await choicesOf(counts(dialog))).toEqual([
        vacationDays.name,
        t('app.leave.settings.counts.own'),
        t('app.leave.settings.counts.none'),
      ]);
      await choose(counts(dialog), t('app.leave.settings.counts.own'));
      await dialog.getByLabel(t('app.leave.settings.ownDays')).fill('5');
      await dialog.getByRole('button', { name: t('app.save'), exact: true }).click();
      await expect(question).toContainText(words.days);
      await expect(question).toContainText(training.name);
      await expectNoWords(page, ENGINE);
      await question.getByRole('button', { name: t('app.cancel'), exact: true }).click();
      await expect(question).toHaveCount(0);
      await dialog.getByRole('button', { name: t('app.save'), exact: true }).click();
      await question.getByRole('button', { name: t('app.leave.settings.countsConfirm'), exact: true }).click();
      await expect(said(page, t('app.admin.saved')).first()).toBeVisible();
      await expect(dialog).toHaveCount(0);
      await expect(row).toContainText(t('app.leave.settings.fact.own'));
      const perLocation = page.getByRole('group', { name: t('app.leave.settings.perYear', { name: training.name }) });
      await expect(perLocation.getByRole('spinbutton')).toHaveValue('5');
      await expect(page.getByRole('group', { name: training.name, exact: true })).toBeVisible(); // its carry-over

      // My leave has a card for each, and the request form says what is left of this one.
      await page.goto(`${base}/leave`);
      await expect(page.getByRole('heading', { level: 2, name: vacationDays.name }).first()).toBeVisible();
      await expect(page.getByRole('heading', { level: 2, name: training.name }).first()).toBeVisible();
      await page.getByRole('button', { name: t('app.leave.home.record'), exact: true }).click();
      const request = page.getByRole('dialog');
      await choose(request.getByLabel(t('app.leave.request.type')), training.name);
      await setDay(request.getByLabel(t('app.leave.request.first')), addDays(monday, 3));
      await expect(request.getByRole('status').first()).toContainText(
        `${training.name}: ${t('app.leave.request.after', { amount: words.left })}`,
      );
      await expectNoWords(page, ENGINE);

      // Reports has a row for each.
      await page.goto(`${base}/leave/reports`);
      await expect(page.getByRole('row').filter({ hasText: training.name })).toHaveCount(1);
      await expect(page.getByRole('row').filter({ hasText: vacationDays.name })).toHaveCount(1);

      // Its allowance is renamed with it, so it can't have the vacation allowance's name.
      await page.goto(`${base}/leave/settings`);
      dialog = await typeDialog(page, t, training.name);
      const name = dialog.getByLabel(t('app.leave.settings.name'), { exact: true });
      await name.fill(vacationDays.name);
      await dialog.getByRole('button', { name: t('app.save'), exact: true }).click();
      await expect(name).toHaveAttribute('aria-invalid', 'true');
      await expectNoWords(page, ENGINE);
      await name.fill(training.name);

      // To the vacation allowance: Training's own goes, which is said first; the leave stays and counts there.
      await choose(counts(dialog), vacationDays.name);
      await dialog.getByRole('button', { name: t('app.save'), exact: true }).click();
      await expect(question).toContainText(words.days);
      await expect(question).toContainText(`${lead(t, 'app.leave.settings.deletes')}${training.name}`);
      await expect(question).toContainText(t('app.leave.settings.deletesHint'));
      await book(addDays(monday, 3), 1);
      await question.getByRole('button', { name: t('app.leave.settings.countsConfirm'), exact: true }).click();
      await expect(question).toContainText(t('app.leave.settings.countsChanged'));
      await expect(question).toContainText(words.more);
      await question.getByRole('button', { name: t('app.leave.settings.countsConfirm'), exact: true }).click();
      await expect(row).toContainText(t('app.leave.settings.fact.counts', { names: vacationDays.name }));
      await expect(perLocation).toHaveCount(0);
      const [only, ...others] = await every<{ id: string; name: string }>(
        alice,
        `/quotas?workspace_id=${leave}`,
        organization,
      );
      expect(others).toEqual([]);
      const { items } = await alice.library<{ items: { used: number }[] }>(
        'GET',
        `/quotas/${only?.id}/balances?subject=${person.id}&date=${monday}`,
        undefined,
        organization,
      );
      expect(items[0]?.used).toBe(4);
      await alice.library('GET', `/bookings/${booked.id}`, undefined, organization);

      // The vacation allowance keeps a type: Training may leave it, then Vacation may not.
      dialog = await typeDialog(page, t, training.name);
      await choose(counts(dialog), t('app.leave.settings.counts.none'));
      await dialog.getByRole('button', { name: t('app.save'), exact: true }).click();
      await question.getByRole('button', { name: t('app.leave.settings.countsConfirm'), exact: true }).click();
      await expect(row).not.toContainText(vacationDays.name);
      const vacation = types.find((type) => type.external_id === 'products.leave.vacation');
      dialog = await typeDialog(page, t, vacation?.name ?? '');
      await choose(counts(dialog), t('app.leave.settings.counts.none'));
      await dialog.getByRole('button', { name: t('app.save'), exact: true }).click();
      await expect(dialog.getByRole('alert')).toBeVisible();
      await dialog.getByRole('button', { name: t('app.cancel'), exact: true }).click();
    });
  });
}
