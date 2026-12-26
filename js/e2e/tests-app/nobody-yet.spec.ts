/**
 * Leave's Team calendar and Resource planning's Schedule in an organization with nobody in People yet: in the
 * timeline's place they say what will be here and lead to adding people; someone added meanwhile brings the timeline
 * without a reload. A timeline whose filter leaves no one says so in the product's words, and clears it.
 */
import { asPerson, PEOPLE } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, RUNS, type T, tagOf } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const ZONE = 'Europe/Berlin';
const PAGES = [
  { product: 'products.leave', path: 'leave/calendar', text: 'app.leave.calendar.addPeople', words: 'app.leave.words' },
  {
    product: 'products.planning',
    path: 'planning',
    text: 'app.planning.schedule.addPeople',
    words: 'app.planning.words',
  },
] as const;

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);

    for (const { product, path, text, words } of PAGES) {
      test(`${path}: with nobody in People it leads to adding people, and shows the timeline once there is someone`, async ({
        page,
      }, info) => {
        const t: T = textsOf(run.language);
        await signIn(page, PEOPLE.alice, t);
        const alice = await asPerson(page);
        const name = `Nobody ${path} ${tagOf(run.language, info)}`;
        const organization = await germanOrganization(alice, name, run.language, ZONE);
        await alice.app('POST', `/products/${product}`, { answers: {} }, organization);

        await page.goto(`/o/${organization}/${path}`);
        const main = page.getByRole('main');
        await expect(main.getByText(t('app.people.nobody'), { exact: true })).toBeVisible();
        await expect(main.getByText(t(text), { exact: true })).toBeVisible();
        const timeline = main.locator('os-timeline');
        await expect(timeline).toHaveCount(0);
        const add = main.getByRole('link', { name: t('app.people.add'), exact: true });
        await expect(add).toHaveAttribute('href', `/o/${organization}/people/new`);
        const load = main.getByRole('link', { name: t('app.people.importCsv'), exact: true });
        await expect(load).toHaveAttribute('href', `/o/${organization}/people/import`);

        // Someone is added elsewhere.
        await alice.library('POST', '/plugins/products/people', { name: 'Nora Vogt', fields: {} }, organization);
        const row = timeline.locator('.b-grid-sub-grid-locked .b-grid-row').filter({ hasText: 'Nora Vogt' });
        await expect(row).toBeVisible();
        await expect(add).toHaveCount(0);

        const said = timeline.locator('.os-empty [role="status"]');
        await expect(said).toHaveText('');
        await timeline.evaluate((element) => {
          (element as HTMLElement & { filter: unknown }).filter = { text: 'nobody of this name' };
        });
        await expect(said).toHaveText(t(`${words}.ui.timeline.no_match`));
        await expect(row).toHaveCount(0);
        await timeline.locator('.os-empty button').click();
        await expect(row).toBeVisible();
        await expect(said).toHaveText('');
      });
    }
  });
}
