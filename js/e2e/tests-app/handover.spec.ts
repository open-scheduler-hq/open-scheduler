/**
 * Handover in the browser (M8 spec §5.1), in English and in German. Alice, the
 * organization's admin, sets a type's handover to "By staff" in its editor and the workspace's utilization strip to
 * "Units left" in its settings. The borrower books a laptop from the pool; on the booking's page they can't check it
 * out, and Alice can. A loan that ended an hour ago was checked out and never returned: the overdue schedule, run
 * through its route, tells Alice in her notifications, and the timeline draws its tail up to now. Alice then takes
 * the first loan back early, releasing the rest of its time.
 */
import type { Page } from '@playwright/test';
import { closedSaying, openedOver } from './admin';
import { invite, PEOPLE, type Person, personFor, readSeed, signedIn } from './api';
import { choose } from './controls';
import { expect, test, watch } from './fixtures';
import { signIn } from './session';
import { type Language, textsOf } from './texts';
import { row } from './timeline';

/** Each project's borrower, so the two projects never share one. */
const CAST: Record<string, keyof typeof PEOPLE> = { chromium: 'uma', german: 'vera' };

/** The overdue notice's title, which the server writes (open_scheduler/notices/texts.py). */
const OVERDUE_NOTICE: Record<Language, (resource: string) => RegExp> = {
  en: (resource) => new RegExp(`^Overdue: ${resource}, due `),
  de: (resource) => new RegExp(`^Überfällig: ${resource}, fällig `),
};

interface Loan {
  id: string;
  version: number;
  end: string;
  checked_out_by?: string | null;
  returned_by?: string | null;
  overdue?: boolean;
}

function heading(page: Page) {
  return page.getByRole('heading', { level: 1 });
}

/** The top of the current hour, moved by `hours`, as the API writes times. */
function hour(hours: number): string {
  const at = new Date();
  at.setUTCMinutes(0, 0, 0);
  return new Date(at.getTime() + hours * 3_600_000).toISOString();
}

test('a laptop loan is checked out and returned on its page, and an overdue one is noticed', async ({
  page,
  browser,
  locale,
  viewport,
  baseURL,
}, info) => {
  test.slow();
  const project = info.project.name;
  const run = info.retry + 1;
  const language: Language = locale?.startsWith('de') ? 'de' : 'en';
  const t = textsOf(language);
  const org = readSeed().organization;
  const who: Person = personFor(CAST[project] ?? 'uma', info.retry);
  const pool = `Laptops ${project} ${run}`;

  // The workspace, the pool of 5 in its tree, a loan type without handover yet, and the borrower as a member.
  const alice = await signedIn(PEOPLE.alice);
  const workspace = await alice.library<{ id: string }>(
    'POST',
    '/workspaces',
    { name: `Loans ${project} ${run}`, time_zone: 'UTC' },
    org,
  );
  const device = await alice.library<{ id: string }>(
    'POST',
    '/resource-types',
    { name: `Device ${project} ${run}` },
    org,
  );
  const laptops = await alice.library<{ id: string }>(
    'POST',
    '/resources',
    { resource_type_id: device.id, name: pool, capacity: 5 },
    org,
  );
  await alice.library('POST', `/workspaces/${workspace.id}/nodes`, { resource_id: laptops.id, position: 0 }, org);
  const type = await alice.library<{ id: string }>(
    'POST',
    '/booking-types',
    {
      workspace_id: workspace.id,
      name: 'Loan',
      blocks: 'shared',
      default_amount: 1,
      granularity: 'minute',
      minute_step: 30,
      color: '#0d9488',
    },
    org,
  );
  const userId = await invite(alice, org, who);
  const roles = await alice.library<{ id: string; preset: string | null }[]>('POST', '/roles/presets', undefined, org);
  await alice.library(
    'POST',
    '/role-assignments',
    {
      role_id: roles.find((role) => role.preset === 'member')?.id ?? '',
      principal: { kind: 'user', id: userId },
      workspace_id: workspace.id,
    },
    org,
  );

  // Alice sets the type's handover in its editor, and the strip to the units left in the workspace's settings.
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${org}/admin/advanced/workspaces/${workspace.id}/booking-types/${type.id}`);
  const editor = await openedOver(page, t('app.editNamed', { name: 'Loan' }));
  await choose(editor.getByLabel(t('app.bookingTypes.handover'), { exact: true }), { value: 'staff' });
  await editor.getByRole('button', { name: t('app.save'), exact: true }).click();
  await closedSaying(page, t('app.admin.saved'));
  const stored = await alice.library<{ handover: string }>('GET', `/booking-types/${type.id}`, undefined, org);
  expect(stored.handover).toBe('staff');
  await page.goto(`/o/${org}/admin/advanced/workspaces/${workspace.id}`);
  const views = page.getByRole('region', { name: t('app.adminWorkspaces.views') });
  await choose(views.getByLabel(t('app.adminWorkspaces.utilization'), { exact: true }), { value: 'left' });
  await views.getByRole('button', { name: t('app.adminWorkspaces.saveViews'), exact: true }).click();
  await expect(views.getByText(t('app.admin.saved'))).toBeVisible();

  // The borrower books a laptop from this hour on, for six hours; Alice lent another one that ended an hour ago.
  const borrower = await signedIn(who);
  const loan = await borrower.library<Loan>(
    'POST',
    '/bookings',
    { booking_type_id: type.id, start: hour(0), end: hour(6), resources: [{ resource_id: laptops.id, amount: 1 }] },
    org,
  );
  const late = await alice.library<Loan>(
    'POST',
    '/bookings',
    {
      booking_type_id: type.id,
      start: hour(-4),
      end: hour(-1),
      booked_for: userId,
      resources: [{ resource_id: laptops.id, amount: 1 }],
    },
    org,
  );
  await alice.library('POST', `/bookings/${late.id}/check-out`, { at: hour(-4) }, org);

  // The borrower, on their own device, sees the loan's page without "Check out".
  const theirs = await browser.newContext({ baseURL, locale, viewport });
  const their = await theirs.newPage();
  await watch(their);
  await signIn(their, who, t);
  await their.goto(`/o/${org}/bookings/${loan.id}`);
  await expect(heading(their)).toHaveText(pool);
  await expect(their).toHaveTitle(new RegExp(`^${pool} · Loan · `));
  await expect(their.getByRole('button', { name: t('app.booking.cancel'), exact: true })).toBeVisible();
  await expect(their.getByRole('button', { name: t('app.handover.checkOut'), exact: true })).toHaveCount(0);
  await theirs.close();

  // Alice checks it out on the same page, with a comment.
  await page.goto(`/o/${org}/bookings/${loan.id}`);
  await page.getByText(t('app.approvals.addComment')).click();
  await page.getByLabel(t('app.approvals.comment'), { exact: true }).fill('Charger included');
  await page.getByRole('button', { name: t('app.handover.checkOut'), exact: true }).click();
  await expect(page.locator('.handover-state')).toContainText(PEOPLE.alice.name);
  await expect(page.getByRole('region', { name: t('app.history.title') })).toContainText(
    t('app.history.checked_out', { who: PEOPLE.alice.name }),
  );
  await expect(page.getByRole('region', { name: t('app.history.title') })).toContainText('Charger included');

  // The overdue schedule, run through its route, tells Alice; the timeline draws the late loan's tail up to now.
  await alice.library('POST', '/schedules/bookings.overdue/run', undefined, org);
  await expect(async () => {
    await page.goto(`/o/${org}/inbox`);
    await expect(
      page
        .getByRole('main')
        .getByRole('listitem')
        .filter({ hasText: OVERDUE_NOTICE[language](pool) })
        .first(),
    ).toBeVisible({
      timeout: 1_000,
    });
  }).toPass({ timeout: 30_000 });
  await page.goto(`/o/${org}/w/${workspace.id}?view=timeline&scale=week&date=${hour(0).slice(0, 10)}`);
  const laptopsRow = await row(page, pool);
  await expect(laptopsRow.locator('.os-overdue-tail')).toHaveCount(1);
  await expect(
    laptopsRow
      .locator('.os-utilization .os-u')
      .filter({ hasText: /^\d+ (of|von) 5$/ })
      .first(),
  ).toBeVisible();

  // Alice takes the first loan back early, ending it now: the rest of its time is free again.
  await page.goto(`/o/${org}/bookings/${loan.id}`);
  await page.getByLabel(t('app.handover.release'), { exact: true }).check();
  await page.getByRole('button', { name: t('app.handover.return'), exact: true }).click();
  await expect(page.locator('.handover-state')).toContainText(
    t('app.handover.returned', { when: '', who: PEOPLE.alice.name }).split(' ')[0] ?? '',
  );
  const back = await alice.library<Loan>('GET', `/bookings/${loan.id}`, undefined, org);
  expect(back.returned_by).toBe(alice.userId);
  expect(new Date(back.end).getTime()).toBeLessThan(new Date(loan.end).getTime());
});
