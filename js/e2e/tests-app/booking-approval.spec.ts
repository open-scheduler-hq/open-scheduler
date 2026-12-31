/**
 * The main flow (M7 spec §1.4, done-when 13), in English on a desktop, in German, and on a
 * phone: Alice asks for vacation on her row, Bob approves it from his approvals, and Alice sees it confirmed: on her
 * open timeline without a reload, in her bell and inbox, and on the booking's page.
 */
import { addDays, approvable, mondayIn, PEOPLE, readSeed, seedWorkspace, signedIn, unread } from './api';
import { expect, problems, test, watch } from './fixtures';
import { signIn } from './session';
import { type Language, textsOf } from './texts';
import { barOf, drawDays, treeRows } from './timeline';

/** Each project books its own week, since Alice's row is the same in every workspace. */
const WEEKS: Record<string, number> = { chromium: 2, german: 3, phone: 4, 'mobile-safari': 5 };

/** The notice's title, which the server writes (open_scheduler/notices/texts.py). */
const APPROVED_NOTICE: Record<Language, string> = {
  en: 'Your booking was approved',
  de: 'Ihre Buchung wurde genehmigt',
};

interface Booking {
  id: string;
  status: string;
}

test('Alice asks for vacation, Bob approves it, and Alice sees it confirmed', async ({
  page,
  browser,
  locale,
  viewport,
  hasTouch,
  isMobile,
  baseURL,
}, info) => {
  const project = info.project.name;
  const language: Language = locale?.startsWith('de') ? 'de' : 'en';
  const t = textsOf(language);
  const phone = isMobile;
  const seed = readSeed();
  const org = seed.organization;
  const aliceApi = await signedIn(PEOPLE.alice);
  const team = await seedWorkspace(aliceApi, org, `${project} asks ${info.retry + 1}`, seed.bob);
  const bobApi = await signedIn(PEOPLE.bob);
  const waitingBefore = await approvable(bobApi, org);
  const unreadBefore = await unread(aliceApi, org);
  // Tuesday and Wednesday; a retry, whose first try may have booked them, takes Thursday and Friday.
  const first = addDays(mondayIn(WEEKS[project] ?? 5), 1 + 2 * info.retry);
  const last = addDays(first, 1);

  // Alice signs in and opens the workspace from its card.
  await signIn(page, PEOPLE.alice, t);
  await expect(page).toHaveURL(new RegExp(`/o/${org}$`));
  await page.getByRole('main').getByRole('link', { name: team.workspace.name, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/o/${org}/w/${team.workspace.id}`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(team.workspace.name);

  // She asks for the two days off: drawn on her row of the timeline, or through "New booking" on a phone.
  const view = phone ? 'calendar' : 'timeline';
  await page.goto(`/o/${org}/w/${team.workspace.id}?view=${view}&scale=week&date=${first}`);
  let form = page.locator('os-timeline dialog.os-sheet os-booking-form');
  if (phone) {
    await page.getByRole('button', { name: t('app.workspace.newBooking'), exact: true }).click();
    form = page.getByRole('dialog').locator('os-booking-form');
    await expect(form.locator('h2')).toHaveText(t('ui.form.new_title'));
    // The form starts on today with no row picked: Alice picks hers and types the days.
    await form
      .locator('.osf-option')
      .filter({ hasText: /^\s*Alice\s*$/ })
      .locator('input')
      .check();
    const typed = (date: string) =>
      new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' }).format(
        new Date(`${date}T00:00:00Z`),
      );
    for (const [edge, date] of [
      ['start', first],
      ['end', last],
    ] as const) {
      const field = form.locator(`.osf-time[data-edge="${edge}"] .osf-date input`);
      await field.fill(typed(date));
      await field.press('Tab');
      await expect(field).toHaveValue(typed(date));
    }
  } else {
    await expect(treeRows(page)).toHaveText(['Alice', 'Bob']);
    await drawDays(page, 'Alice', first, last);
  }
  await expect(form.locator('h2')).toHaveText(t('ui.form.new_title'));
  const save = form.locator('[name="save"]');
  await expect(save).toHaveText(t('ui.form.request'));
  const written = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/bookings' &&
      !new URL(response.url()).searchParams.has('dry_run'),
  );
  await save.click();
  const response = await written;
  expect(response.status(), await response.text()).toBe(201);
  const booking = (await response.json()) as Booking;
  expect(booking.status).toBe('requested');
  const shown = phone
    ? page.locator(`os-calendar .b-cal-event-wrap[data-event-id="${booking.id}"]`).first()
    : barOf(page, booking.id);
  await expect(shown).toHaveClass(/os-pending/);

  // Bob signs in on his own device: his approvals went up by one; he approves it there.
  const bobs = await browser.newContext({ baseURL, locale, viewport, hasTouch, isMobile });
  const bob = await bobs.newPage();
  await watch(bob);
  await signIn(bob, PEOPLE.bob, t);
  // Beside the bell, outside the menu (M10 spec §2.4).
  const approvals = bob.getByRole('banner').getByRole('link', {
    name: t('app.shell.approvalsWaiting', { count: waitingBefore + 1 }),
  });
  await expect(approvals).toBeVisible();
  await approvals.click();
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText(t('app.approvals.title'));
  if (language === 'de') await expect(bob.getByRole('heading', { level: 1 })).toHaveText('Genehmigungen');
  const what = t('app.approvals.what', { type: 'Vacation', person: 'Alice' });
  const decision = bob.locator('li.decision').filter({ hasText: team.workspace.name });
  await expect(decision.getByRole('heading', { level: 2 })).toHaveText(what);
  if (!phone) {
    // The decision stands at the card's right edge, and unfolding the comment moves nothing from under the mouse.
    const approve = decision.getByRole('button', { name: t('app.approvals.approve'), exact: true });
    const [card, before] = [await decision.boundingBox(), await approve.boundingBox()];
    if (!card || !before) throw new Error('the request is not on the page');
    expect(before.x).toBeGreaterThan(card.x + card.width / 2);
    await decision.getByRole('button', { name: t('app.approvals.addComment'), exact: true }).click();
    const comment = decision.getByRole('textbox', { name: t('app.approvals.comment') });
    await expect(comment).toBeVisible();
    // The field opens under the buttons, not at the other end of a wide card.
    const field = async () => {
      const box = await comment.boundingBox();
      return box ? { width: box.width, right: box.x + box.width } : { width: 0, right: 0 };
    };
    await expect.poll(async () => (await field()).width).toBeGreaterThan(400);
    expect((await field()).right).toBeGreaterThan(before.x);
    expect(await approve.boundingBox()).toEqual(before);
  }
  await decision.getByRole('button', { name: t('app.approvals.approve'), exact: true }).click();
  await expect(bob.getByText(t('app.approvals.approved', { what }))).toBeVisible();

  // Alice's open page shows it confirmed without a reload.
  await expect(shown).not.toHaveClass(/os-pending/);
  // Her bell (read again when she comes back to the tab) went up by one; her inbox opens the booking's details, over it.
  const said = t('app.shell.notifications');
  const bell = page.getByRole('banner').getByRole('link', { name: new RegExp(`^${said}`) });
  const more = t('app.shell.notificationsUnread', { count: unreadBefore + 1 });
  await expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(bell).toHaveAttribute('aria-label', more, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await bell.click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.inbox.title'));
  await page.getByRole('main').getByRole('button', { name: APPROVED_NOTICE[language] }).first().click();
  await expect(page).toHaveURL(new RegExp(`/o/${org}/inbox\\?booking=${booking.id}$`));
  const details = page.getByRole('dialog');
  await expect(details.getByText(t('app.status.confirmed'), { exact: true })).toBeVisible();
  if (language === 'de') await expect(details.getByText('Bestätigt', { exact: true })).toBeVisible();

  if (project === 'chromium') {
    // The list view shows it confirmed too.
    await page.goto(`/o/${org}/w/${team.workspace.id}?view=list`);
    const row = page.locator('os-list .b-grid-row').filter({ hasText: 'Vacation' });
    await expect(row.first()).toContainText(t('ui.status.confirmed'));
  }

  expect(problems(bob)).toEqual([]);
  await bobs.close();
});
