/**
 * The equipment pack in the browser (M8 spec §8.5), in English and in German. Cyrus isn't on the
 * microscope's qualified list, so his booking is refused; Flora's is asked for, and Gus, its responsible, approves it on
 * his approvals page. A booking for Flora that starts within the hour (Alice books it, past the notice rule, and Gus
 * approves it) is checked out by Flora on its page and returned early, giving back the rest of its time. The
 * microscope's page shows its picture, and the QR sheet's address for it opens that page.
 */
import type { Page } from '@playwright/test';
import { type Api, every, PEOPLE, signedIn } from './api';
import { expect, test, watch } from './fixtures';
import { signIn } from './session';
import { booked, CAST, freeWeek, ROWS, resourceOf, TEMPLATE_NAMES, templatesSeed } from './templates';
import { type Language, textsOf } from './texts';

interface Written {
  id: string;
  status: string;
  approval_stage: string | null;
  end: string;
  returned_by: string | null;
  checked_out_by: string | null;
}

const BOOKING: Record<Language, string> = { en: 'Booking', de: 'Buchung' };
const MICROSCOPE = 'Confocal microscope';
const STEP_MS = 30 * 60_000;

function heading(page: Page) {
  return page.getByRole('heading', { level: 1 });
}

async function typeId(api: Api, org: string, workspace: string, name: string): Promise<string> {
  const types = await every<{ id: string; name: string }>(
    api,
    `/booking-types?workspace_id=${workspace}&limit=100`,
    org,
  );
  const found = types.find((type) => type.name === name);
  if (!found) throw new Error(`no "${name}"`);
  return found.id;
}

/** The first two hours on `resource`, starting on a half hour within the next day, that nothing books. */
async function freeSoon(api: Api, org: string, resource: string): Promise<[Date, Date]> {
  const first = Math.ceil(Date.now() / STEP_MS) * STEP_MS + STEP_MS;
  for (let start = first; start < first + 20 * 3_600_000; start += STEP_MS) {
    const end = start + 2 * 3_600_000;
    const [from, to] = [new Date(start).toISOString(), new Date(end).toISOString()];
    const found = await every<{ status: string }>(
      api,
      `/bookings?resource_id=${resource}&from=${from}&to=${to}&limit=100`,
      org,
    );
    if (!found.some((booking) => booking.status === 'requested' || booking.status === 'confirmed'))
      return [new Date(start), new Date(end)];
  }
  throw new Error('the microscope is booked all day');
}

test('only the qualified book the microscope; its responsible approves; it is checked out, returned, and printed', async ({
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
  const workspace = seed.workspaces[language].equipment;
  const workspaceName = TEMPLATE_NAMES[language][1] ?? '';
  const microscope = resourceOf(seed, ROWS.microscope);
  const [cyrus, flora, gus] = await Promise.all([signedIn(CAST.cyrus), signedIn(CAST.flora), signedIn(CAST.gus)]);
  const alice = await signedIn(PEOPLE.alice);
  const booking = await typeId(alice, org, workspace, BOOKING[language]);

  // A stale request from an earlier try would wait on Gus's page: Flora withdraws hers.
  const now = new Date();
  for (const stale of await every<{ id: string }>(
    flora,
    `/bookings?workspace_id=${workspace}&mine=true&status=requested&from=${now.toISOString()}&to=${new Date(now.getTime() + 90 * 86_400_000).toISOString()}&limit=100`,
    org,
  )) {
    await flora.library('POST', `/bookings/${stale.id}/cancel`, {}, org);
  }

  // A Tuesday morning two to eight weeks out: within the notice rule's 1 to 60 days (at most 57), inside opening hours.
  // In December, holidays and the samples leave few of these weeks free, and each project takes one.
  const monday = await freeWeek(alice, seed, { project: info.project.name, resources: [microscope], from: 2, to: 8 });
  const tuesday = new Date(Date.parse(`${monday}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const slot = {
    booking_type_id: booking,
    start: `${tuesday}T09:00:00Z`,
    end: `${tuesday}T11:00:00Z`,
    resources: [{ resource_id: microscope }],
  };

  // Cyrus isn't qualified: refused.
  const refused = await cyrus.libraryResponse('POST', '/bookings', slot, org);
  expect(refused.status()).toBe(422);
  expect(await refused.text()).toContain('booking.not_allowed_user');

  // Flora is: asked for, waiting for the microscope's responsible.
  const asked = await flora.library<Written>('POST', '/bookings', slot, org);
  expect([asked.status, asked.approval_stage]).toEqual(['requested', 'responsible']);

  // Gus approves on his approvals page, on his own device.
  const guses = await browser.newContext({ baseURL, locale, viewport, timezoneId: 'UTC' });
  const gusPage = await guses.newPage();
  await watch(gusPage);
  await signIn(gusPage, CAST.gus, t);
  await gusPage.goto(`/o/${org}/approvals`);
  await expect(heading(gusPage)).toHaveText(t('app.approvals.title'));
  const what = t('app.approvals.what', { type: BOOKING[language], person: CAST.flora.name });
  const decision = gusPage
    .locator('li.decision')
    .filter({ hasText: workspaceName })
    .filter({ has: gusPage.getByRole('heading', { level: 2, name: what, exact: true }) });
  await expect(decision).toHaveCount(1);
  await decision.getByRole('button', { name: t('app.approvals.approve'), exact: true }).click();
  await expect(gusPage.getByText(t('app.approvals.approved', { what }))).toBeVisible();
  await guses.close();
  expect((await flora.library<Written>('GET', `/bookings/${asked.id}`, undefined, org)).status).toBe('confirmed');

  // A booking that starts within the hour: Alice books it for Flora past the notice rule; Gus approves.
  const [start, end] = await freeSoon(alice, org, microscope);
  const soon = await alice.library<Written>(
    'POST',
    '/bookings',
    {
      ...slot,
      start: start.toISOString(),
      end: end.toISOString(),
      booked_for: seed.users.flora,
      override_rules: true,
    },
    org,
  );
  if (soon.status === 'requested') await gus.library('POST', `/bookings/${soon.id}/approve`, {}, org);

  // Flora checks it out on its page, then returns it early, giving back the rest of its time.
  const floras = await browser.newContext({ baseURL, locale, viewport, timezoneId: 'UTC' });
  const their = await floras.newPage();
  await watch(their);
  await signIn(their, CAST.flora, t);
  await their.goto(`/o/${org}/bookings/${soon.id}`);
  const { name } = await flora.library<{ name: string }>('GET', `/resources/${microscope}`, undefined, org);
  await expect(heading(their)).toHaveText(name);
  await expect(their).toHaveTitle(new RegExp(`^${name} · ${BOOKING[language]} · `));
  await their.getByRole('button', { name: t('app.handover.checkOut'), exact: true }).click();
  await expect(their.locator('.handover-state')).toContainText(CAST.flora.name);
  await their.getByLabel(t('app.handover.release'), { exact: true }).check();
  await their.getByRole('button', { name: t('app.handover.return'), exact: true }).click();
  await expect(their.locator('.handover-state')).toContainText(
    t('app.handover.returned', { when: '', who: CAST.flora.name }).split(' ')[0] ?? '',
  );
  await floras.close();
  const back = await flora.library<Written>('GET', `/bookings/${soon.id}`, undefined, org);
  expect([back.checked_out_by, back.returned_by]).toEqual([seed.users.flora, seed.users.flora]);
  expect(new Date(back.end).getTime()).toBeLessThan(end.getTime());
  expect(await booked(alice, org, [microscope], back.end, end.toISOString())).toBe(false);

  // The microscope's page shows its picture; the QR sheet's address for it opens that page.
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${org}/r/${microscope}`);
  await expect(heading(page)).toHaveText(MICROSCOPE);
  const picture = page.getByRole('img', { name: MICROSCOPE, exact: true });
  await expect(picture).toBeVisible();
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  await page.goto(`/o/${org}/admin/advanced/workspaces/${workspace}/qr`);
  await expect(heading(page)).toHaveText(t('app.workspaceAdmin.qr'));
  const code = page.locator('.qr-sheet figure').filter({ has: page.locator('.qr-name', { hasText: MICROSCOPE }) });
  const address = (await code.locator('.qr-link').textContent())?.trim() ?? '';
  expect(address).toMatch(new RegExp(`/o/${org}/r/${microscope}$`));
  await page.goto(address);
  await expect(heading(page)).toHaveText(MICROSCOPE);

  for (const api of [cyrus, flora, gus, alice]) await api.request.dispose();
});
