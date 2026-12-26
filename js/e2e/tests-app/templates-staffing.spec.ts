/**
 * The staffing pack in the browser (M8 spec §8.5), in English and in German. Hugo, the planner,
 * allocates a person half-time to the website relaunch as tentative: the person's utilization strip shows the lighter,
 * tentative share. A second allocation the same day takes them over their hours and warns. Hugo makes the first
 * definite, and the strip shows them over. Alice's budget panel on the relaunch's type shows the hours booked.
 */
import type { Page } from '@playwright/test';
import { openedOver } from './admin';
import { type Api, addDays, every, PEOPLE, signedIn } from './api';
import { expect, test, watch } from './fixtures';
import { signIn } from './session';
import { CAST, freeWeek, ROWS, resourceOf, TEMPLATE_NAMES, templatesSeed } from './templates';
import { type Language, textsOf } from './texts';
import { row } from './timeline';

interface Written {
  id: string;
  tentative: boolean;
  version: number;
  warnings: { code: string }[];
}

const PROJECTS: Record<Language, { website: string; mobile: string; budget: string }> = {
  en: { website: 'Website relaunch', mobile: 'Mobile app', budget: 'Budget: Website relaunch' },
  de: { website: 'Website-Relaunch', mobile: 'Mobile App', budget: 'Budget: Website-Relaunch' },
};

/** Each project's person, so the two projects never share one. */
const CAST_ROWS: Record<string, { external: string; name: string }> = {
  chromium: { external: ROWS.david, name: 'David Kim' },
  german: { external: ROWS.hannah, name: 'Hannah Müller' },
};

function heading(page: Page) {
  return page.getByRole('heading', { level: 1 });
}

async function idsOf(api: Api, org: string, workspace: string, language: Language) {
  const types = await every<{ id: string; name: string }>(
    api,
    `/booking-types?workspace_id=${workspace}&limit=100`,
    org,
  );
  const quotas = await every<{ id: string; name: string }>(api, `/quotas?workspace_id=${workspace}&limit=100`, org);
  const find = <T extends { name: string }>(items: T[], name: string): T => {
    const found = items.find((item) => item.name === name);
    if (!found) throw new Error(`no "${name}"`);
    return found;
  };
  const names = PROJECTS[language];
  return {
    website: find(types, names.website).id,
    mobile: find(types, names.mobile).id,
    budget: find(quotas, names.budget).id,
  };
}

test('a tentative allocation is the lighter share, a second one goes over, and the budget counts the hours', async ({
  page,
  browser,
  locale,
  viewport,
  baseURL,
}, info) => {
  test.slow();
  const language: Language = locale?.startsWith('de') ? 'de' : 'en';
  const t = textsOf(language);
  const seed = await templatesSeed();
  const org = seed.organization;
  const workspace = seed.workspaces[language].staffing;
  const cast = CAST_ROWS[info.project.name] ?? CAST_ROWS.chromium;
  if (!cast) throw new Error('no person for the project');
  const person = resourceOf(seed, cast.external);
  const hugo = await signedIn(CAST.hugo);
  const alice = await signedIn(PEOPLE.alice);
  const ids = await idsOf(alice, org, workspace, language);
  const monday = await freeWeek(alice, seed, { project: info.project.name, resources: [person], from: 10, to: 40 });
  const tuesday = addDays(monday, 1);
  const day = { start: `${tuesday}T00:00:00Z`, end: `${addDays(tuesday, 1)}T00:00:00Z` };

  // Half of the person's eight hours, tentative.
  const first = await hugo.library<Written>(
    'POST',
    '/bookings',
    { booking_type_id: ids.website, ...day, resources: [{ resource_id: person, amount: 4 }], tentative: true },
    org,
  );
  expect(first.tentative).toBe(true);
  expect(first.warnings).toEqual([]);

  // Hugo's timeline: the strip's cell for Tuesday holds the tentative share.
  const hugos = await browser.newContext({ baseURL, locale, viewport, timezoneId: 'UTC' });
  const hugoPage = await hugos.newPage();
  await watch(hugoPage);
  await signIn(hugoPage, CAST.hugo, t);
  const open = async () => {
    await hugoPage.goto(`/o/${org}/w/${workspace}?view=timeline&scale=week&date=${tuesday}`);
    await expect(heading(hugoPage)).toHaveText(TEMPLATE_NAMES[language][2] ?? '');
    return (await row(hugoPage, cast.name)).locator(`.os-utilization .os-u[data-start="${tuesday}"]`);
  };
  let cell = await open();
  await expect(cell.locator('.os-u-tentative')).toHaveCount(1);
  await expect(cell).not.toHaveClass(/os-u-over/);

  // Six more hours on the mobile app the same day: over the person's hours, which warns.
  const second = await hugo.library<Written>(
    'POST',
    '/bookings',
    { booking_type_id: ids.mobile, ...day, resources: [{ resource_id: person, amount: 6 }] },
    org,
  );
  expect(second.warnings.length).toBeGreaterThan(0);

  // Hugo makes the first definite: no tentative share left, and the day is over.
  const definite = await hugo.library<Written>('PATCH', `/bookings/${first.id}`, { tentative: false }, org);
  expect(definite.tentative).toBe(false);
  cell = await open();
  await expect(cell.locator('.os-u-tentative')).toHaveCount(0);
  await expect(cell).toHaveClass(/os-u-over/);
  await hugos.close();

  // The budget of the relaunch's type, from its row, shows Alice what its balance says.
  const balance = (
    await alice.library<{ items: { used: number; requested: number; remaining: number }[] }>(
      'GET',
      `/quotas/${ids.budget}/balances`,
      undefined,
      org,
    )
  ).items[0];
  if (!balance) throw new Error('no budget balance');
  const used = balance.used + balance.requested;
  expect(used).toBeGreaterThanOrEqual(4);
  const number = new Intl.NumberFormat(language === 'de' ? 'de-DE' : 'en-US', { maximumFractionDigits: 2 });
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${org}/admin/advanced/workspaces/${workspace}/booking-types`);
  await page
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: PROJECTS[language].website, exact: true }) })
    .getByRole('button', { name: t('app.budget.title'), exact: true })
    .click();
  await expect(await openedOver(page, t('app.budget.of', { type: PROJECTS[language].website }))).toContainText(
    t('app.budget.use', {
      used: number.format(used),
      total: number.format(used + balance.remaining),
      left: number.format(balance.remaining),
    }),
  );

  for (const api of [hugo, alice]) await api.request.dispose();
});
