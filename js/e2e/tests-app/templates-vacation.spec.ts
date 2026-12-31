/**
 * The vacation pack in the browser (M8 spec §8.5), in English, in German and on a phone. Yara
 * asks for three days, the last a half day, on "New booking": the form says what it leaves of her vacation days. Zeno,
 * her manager, approves on his approvals page, then Bea (HR); her balance is 2.5 days lower than before. Cyrus asks for
 * a day on which Yara and Chiara are away, and is warned about the limit. Yara's sick leave shows to Cyrus as "Away",
 * and Cyrus can't read Yara's balance.
 */
import type { Page } from '@playwright/test';
import { type Api, addDays, every, PEOPLE, signedIn } from './api';
import { expect, test, watch } from './fixtures';
import { signIn } from './session';
import { CAST, freeWeek, ROWS, resourceOf, TEMPLATE_NAMES, templatesSeed } from './templates';
import { type Language, textsOf } from './texts';

interface Written {
  id: string;
  status: string;
  approval_stage: string | null;
  warnings: { code: string }[];
}

const TYPES: Record<Language, { vacation: string; sick: string; away: string; quota: string; hr: string }> = {
  en: { vacation: 'Vacation', sick: 'Sick leave', away: 'Away', quota: 'Vacation days', hr: 'HR' },
  de: { vacation: 'Urlaub', sick: 'Krankheit', away: 'Abwesend', quota: 'Urlaubstage', hr: 'Personalabteilung' },
};

function heading(page: Page) {
  return page.getByRole('heading', { level: 1 });
}

/** The workspace's booking types and quota by name. */
async function named(api: Api, org: string, workspace: string, language: Language) {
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
  const names = TYPES[language];
  return {
    vacation: find(types, names.vacation).id,
    sick: find(types, names.sick).id,
    quota: find(quotas, names.quota).id,
  };
}

async function remaining(api: Api, org: string, quota: string, subject: string, date: string): Promise<number> {
  const page = await api.library<{ items: { remaining: number }[] }>(
    'GET',
    `/quotas/${quota}/balances?date=${date}&subject=${subject}`,
    undefined,
    org,
  );
  const found = page.items[0];
  if (!found) throw new Error('no balance');
  return found.remaining;
}

test('leave is asked for with what it leaves, approved in two stages, limited, and kept private', async ({
  page,
  browser,
  locale,
  viewport,
  baseURL,
  isMobile,
  hasTouch,
}, info) => {
  test.slow();
  const language: Language = locale?.startsWith('de') ? 'de' : 'en';
  const t = textsOf(language);
  const seed = await templatesSeed();
  const org = seed.organization;
  const workspace = seed.workspaces[language].vacation;
  const workspaceName = TEMPLATE_NAMES[language][0] ?? '';
  const [yara, cyrus, zeno, bea] = await Promise.all([
    signedIn(CAST.yara),
    signedIn(CAST.cyrus),
    signedIn(CAST.zeno),
    signedIn(CAST.bea),
  ]);
  const alice = await signedIn(PEOPLE.alice);
  const anna = resourceOf(seed, ROWS.yara);
  const ben = resourceOf(seed, ROWS.cyrus);
  const chiara = resourceOf(seed, ROWS.chiara);
  const ids = await named(yara, org, workspace, language);

  // A stale request from an earlier try would wait on the same page: Yara withdraws hers.
  for (const stale of await every<{ id: string; status: string }>(
    yara,
    `/bookings?workspace_id=${workspace}&mine=true&status=requested&from=${addDays(new Date().toISOString().slice(0, 10), -1)}T00:00:00Z&to=${addDays(new Date().toISOString().slice(0, 10), 380)}T00:00:00Z&limit=100`,
    org,
  )) {
    await yara.library('POST', `/bookings/${stale.id}/cancel`, {}, org);
  }

  const monday = await freeWeek(alice, seed, {
    project: info.project.name,
    resources: [anna, ben, chiara],
    from: 10,
    to: 40,
  });
  const wednesday = addDays(monday, 2);
  const before = await remaining(yara, org, ids.quota, anna, monday);

  // Yara asks on "New booking": Monday morning to Wednesday noon. The form says what it uses and leaves.
  await signIn(page, CAST.yara, t);
  await page.goto(`/o/${org}/w/${workspace}?view=list`);
  await expect(heading(page)).toHaveText(workspaceName);
  await page.getByRole('button', { name: t('app.workspace.newBooking'), exact: true }).click();
  const form = page.getByRole('dialog').locator('os-booking-form');
  await expect(form.locator('h2')).toHaveText(t('ui.form.new_title'));
  await form.locator('[name="type"]').selectOption({ label: TYPES[language].vacation });
  await form
    .locator('.osf-option')
    .filter({ hasText: /^\s*Anna Schmidt\s*$/ })
    .locator('input')
    .check();
  const typed = (date: string) =>
    new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' }).format(
      new Date(`${date}T00:00:00Z`),
    );
  for (const [edge, date, half] of [
    ['start', monday, 'am'],
    ['end', wednesday, 'am'],
  ] as const) {
    const field = form.locator(`.osf-time[data-edge="${edge}"] .osf-date input`);
    await field.fill(typed(date));
    await field.press('Tab');
    await expect(field).toHaveValue(typed(date));
    await form.locator(`select[name="${edge}-half"]`).selectOption(half);
  }
  const lines = form.locator('.osf-lines');
  await expect(lines).toContainText(TYPES[language].quota);
  await expect(lines).toContainText(/2[.,]5/);
  const written = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/bookings' &&
      !new URL(response.url()).searchParams.has('dry_run'),
  );
  await form.locator('[name="save"]').click();
  const response = await written;
  expect(response.status(), await response.text()).toBe(201);
  const asked = (await response.json()) as Written;
  expect([asked.status, asked.approval_stage]).toEqual(['requested', 'manager']);

  // Zeno approves on his approvals page, on his own device; then Bea, as HR.
  const zenos = await browser.newContext({ baseURL, locale, viewport, isMobile, hasTouch, timezoneId: 'UTC' });
  const zenoPage = await zenos.newPage();
  await watch(zenoPage);
  await signIn(zenoPage, CAST.zeno, t);
  await zenoPage.goto(`/o/${org}/approvals`);
  await expect(heading(zenoPage)).toHaveText(t('app.approvals.title'));
  const what = t('app.approvals.what', { type: TYPES[language].vacation, person: CAST.yara.name });
  const decision = zenoPage
    .locator('li.decision')
    .filter({ hasText: workspaceName })
    .filter({ has: zenoPage.getByRole('heading', { level: 2, name: what, exact: true }) });
  await expect(decision).toHaveCount(1);
  await decision.getByRole('button', { name: t('app.approvals.approve'), exact: true }).click();
  // HR decides after him: it isn't approved yet, and the page says whom it waits for.
  await expect(zenoPage.getByText(t('app.approvals.stageApproved', { stage: TYPES[language].hr, what }))).toBeVisible();
  await zenos.close();
  const staged = await bea.library<Written>('GET', `/bookings/${asked.id}`, undefined, org);
  expect([staged.status, staged.approval_stage]).toEqual(['requested', 'hr']);
  const approved = await bea.library<Written>('POST', `/bookings/${asked.id}/approve`, {}, org);
  expect(approved.status).toBe('confirmed');
  expect(await remaining(yara, org, ids.quota, anna, monday)).toBe(before - 2.5);

  // Chiara is away on Monday too: Cyrus's request for that day is the third in the team, and warns.
  await alice.library(
    'POST',
    '/bookings',
    {
      booking_type_id: ids.vacation,
      start: `${monday}T00:00:00Z`,
      end: `${addDays(monday, 1)}T00:00:00Z`,
      resources: [{ resource_id: chiara }],
    },
    org,
  );
  const third = await cyrus.library<Written>(
    'POST',
    '/bookings',
    {
      booking_type_id: ids.vacation,
      start: `${monday}T00:00:00Z`,
      end: `${addDays(monday, 1)}T00:00:00Z`,
      resources: [{ resource_id: ben }],
    },
    org,
  );
  expect(third.warnings.map((warning) => warning.code)).toContain('booking.concurrent_limit');

  // Yara is ill on Thursday: Cyrus sees her away, not why.
  const thursday = addDays(monday, 3);
  const sick = await yara.library<Written>(
    'POST',
    '/bookings',
    {
      booking_type_id: ids.sick,
      start: `${thursday}T00:00:00Z`,
      end: `${addDays(thursday, 1)}T00:00:00Z`,
      resources: [{ resource_id: anna }],
    },
    org,
  );
  const seen = await cyrus.library<{
    bookings: { id: string }[];
    private_bookings: { id: string; start: string; label: string }[];
  }>(
    'GET',
    `/workspaces/${workspace}/timeline?from=${monday}T00:00:00Z&to=${addDays(monday, 7)}T00:00:00Z&locale=${language}`,
    undefined,
    org,
  );
  expect(seen.bookings.map((booking) => booking.id)).not.toContain(sick.id);
  // A private booking's block has an id of its own: Yara's is the one on Thursday.
  const block = seen.private_bookings.find((found) => Date.parse(found.start) === Date.parse(`${thursday}T00:00:00Z`));
  expect(block?.label).toBe(TYPES[language].away);

  // Cyrus can read his own balance, not Yara's.
  await remaining(cyrus, org, ids.quota, ben, monday);
  const refused = await cyrus.libraryResponse(
    'GET',
    `/quotas/${ids.quota}/balances?date=${monday}&subject=${anna}`,
    undefined,
    org,
  );
  expect(refused.status()).toBe(403);

  for (const api of [yara, cyrus, zeno, bea, alice]) await api.request.dispose();
});
