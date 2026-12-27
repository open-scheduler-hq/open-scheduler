/**
 * What a booking is, over the list it was pressed in (src/ui/details-dialog.tsx, src/pages/details-over.tsx), on
 * Equipment's My bookings: the list keeps its place, the buttons stay in view while the facts scroll, "Change" takes the
 * dialog's place and gives it back, and Back closes it. And what an item is, over Find & book. On a desktop and on
 * phones.
 */
import { asPerson, mondayIn, PEOPLE } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, tagOf } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

test('a booking’s details open over the list it is in', async ({ page }, info) => {
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const organization = await germanOrganization(alice, `Details ${tagOf('en', info)}`, 'en', 'Europe/Berlin');
  await alice.app('POST', '/products/products.equipment', { answers: {} }, organization);
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  const { categories } = await library<{
    categories: { resource_type_id: string; booking_type_id: string; preset: string }[];
  }>('GET', '/plugins/products/equipment');
  const rooms = categories.find(({ preset }) => preset === 'room');
  const room = await library<{ id: string }>('POST', '/plugins/products/equipment/items', {
    category_id: rooms?.resource_type_id,
    name: 'Ada',
    capacity: 1,
  });
  // More of them than the window shows, so that the list has a place to keep.
  const made: string[] = [];
  const opens = Date.parse(`${mondayIn(1)}T08:00:00Z`);
  for (const each of Array.from({ length: 14 }, (_, index) => index)) {
    const { id } = await library<{ id: string }>('POST', '/bookings', {
      booking_type_id: rooms?.booking_type_id,
      start: new Date(opens + each * 30 * 60_000).toISOString(),
      end: new Date(opens + (each + 1) * 30 * 60_000).toISOString(),
      resources: [{ resource_id: room.id }],
      description: Array.from({ length: 30 }, (_, line) => `Point ${line + 1} of the agenda`).join('\n'),
    });
    made.push(id);
  }
  const list = `/o/${organization}/equipment/bookings`;
  await page.goto(list);
  const rows = page.getByRole('main').getByRole('listitem');
  await expect(rows).toHaveCount(14);
  const link = rows.nth(9).getByRole('link', { name: 'Ada', exact: true });
  await link.scrollIntoViewIfNeeded();
  const place = await link.boundingBox();
  await link.click();

  const details = page.getByRole('dialog', { name: 'Ada', exact: true });
  const button = (key: string) => details.getByRole('button', { name: t(key), exact: true });
  await expect(page).toHaveURL(`${list}?booking=${made[9]}`);
  await expect(details.getByRole('heading', { name: t('app.history.title') })).toBeAttached();
  for (const to of ['start', 'end'] as const) {
    await details.locator('.dialog-body').evaluate((body, where) => {
      if (body.scrollHeight <= body.clientHeight) throw new Error('nothing to scroll');
      body.scrollTop = where === 'start' ? 0 : body.scrollHeight;
    }, to);
    for (const key of ['app.booking.cancel', 'app.equipment.change.button', 'app.close']) {
      await expect(button(key)).toBeInViewport({ ratio: 1 });
    }
  }

  await test.step('“Change” takes its place, and gives it back with what was changed', async () => {
    const shown = page.locator('[role="dialog"]').filter({ visible: true });
    await button('app.equipment.change.button').click();
    const form = page.getByRole('dialog', { name: t('app.equipment.change.title') });
    const note = form.getByLabel(t('app.equipment.book.note'), { exact: true });
    await note.fill('Porto');
    await expect(shown).toHaveCount(1);
    // Back is the form's first, and asks; then the details are there again.
    await page.goBack();
    await expect(form).toContainText(t('app.discard.question'));
    await form.getByRole('button', { name: t('app.discard.yes'), exact: true }).click();
    await expect(form).toHaveCount(0);
    await expect(shown).toHaveCount(1);
    await expect(button('app.equipment.change.button')).toBeFocused();
    await expect(page).toHaveURL(`${list}?booking=${made[9]}`);
    await button('app.equipment.change.button').click();
    await note.fill('Porto');
    await form.getByRole('button', { name: t('app.equipment.change.submit'), exact: true }).click();
    await expect(details.getByText(t('app.equipment.change.done'))).toBeVisible();
    await expect(details.getByText('Porto', { exact: true })).toBeVisible();
  });

  await test.step('Back closes it, and the list is where it was', async () => {
    await page.goBack();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expect(page).toHaveURL(list);
    await expect(link).toBeFocused();
    expect((await link.boundingBox())?.y).toBeCloseTo(place?.y ?? 0, 0);
  });

  await test.step('cancelled there, it goes from the list', async () => {
    await link.click();
    await button('app.booking.cancel').click();
    await button('app.booking.cancelConfirm').click();
    await expect(details.getByText(t('app.status.cancelled'), { exact: true })).toBeVisible();
    await button('app.close').click();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expect(rows.nth(9)).not.toContainText(t('app.status.confirmed'));
  });
});

test('an item’s details open over Find & book, and a booking’s over them', async ({ page }, info) => {
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const organization = await germanOrganization(alice, `Item ${tagOf('en', info)}`, 'en', 'Europe/Berlin');
  await alice.app('POST', '/products/products.equipment', { answers: {} }, organization);
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  const { categories } = await library<{
    categories: { resource_type_id: string; booking_type_id: string; preset: string }[];
  }>('GET', '/plugins/products/equipment');
  const loans = categories.find(({ preset }) => preset === 'loan');
  const { calendar_id } = await library<{ calendar_id: string }>('PUT', '/plugins/products/equipment/hours', {
    weeks: [{ days: Object.fromEntries(DAYS.map((day) => [day, [{ start: '00:00', end: '24:00' }]])) }],
  });
  await library('PATCH', `/calendars/${calendar_id}`, { holidays: [] });
  for (const each of Array.from({ length: 12 }, (_, index) => index + 1)) {
    await library('POST', '/plugins/products/equipment/items', {
      category_id: loans?.resource_type_id,
      name: `Camera ${String(each).padStart(2, '0')}`,
      description: Array.from({ length: 30 }, (_, line) => `Part ${line + 1} of the kit`).join('\n'),
      capacity: 3,
    });
  }
  await page.goto(`/o/${organization}/equipment`);
  const link = page.getByRole('main').getByRole('link', { name: 'Camera 11', exact: true });
  await link.scrollIntoViewIfNeeded();
  const list = page.url();
  const place = await link.boundingBox();
  await link.click();

  const shown = page.locator('[role="dialog"]').filter({ visible: true });
  const details = page.getByRole('dialog', { name: 'Camera 11', exact: true });
  const book = details.getByRole('button', { name: t('app.equipment.item.book'), exact: true });
  await expect(book).toBeVisible();
  await expect(page).toHaveURL(/[?&]resource=/);
  // Nothing in it is wider than it is.
  expect(await details.locator('.dialog-body').evaluate((body) => body.scrollWidth - body.clientWidth)).toBe(0);

  await test.step('“Book” takes their place, and they show what was booked', async () => {
    await book.click();
    const form = page.getByRole('dialog', { name: t('app.equipment.book.title', { name: 'Camera 11' }) });
    await expect(shown).toHaveCount(1);
    await form.getByRole('button', { name: t('app.equipment.book.submit'), exact: true }).click();
    await expect(form).toHaveCount(0);
    await expect(details).toBeVisible();
    await expect(shown).toHaveCount(1);
  });

  await test.step('a booking of it opens over them, and Back leads through both to the list', async () => {
    await details.getByRole('listitem').getByRole('link').first().click();
    await expect(page).toHaveURL(/[?&]resource=[^&]+&booking=/);
    await expect(page.getByRole('dialog').getByRole('heading', { name: t('app.history.title') })).toBeVisible();
    await expect(shown).toHaveCount(1);
    await page.goBack();
    await expect(page).toHaveURL(/[?&]resource=[^&]+$/);
    await expect(book).toBeVisible();
    await page.goBack();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    expect(page.url()).toBe(list);
    await expect(link).toBeFocused();
    expect((await link.boundingBox())?.y).toBeCloseTo(place?.y ?? 0, 0);
  });

  await test.step('after a reload with both open, each still closes by itself', async () => {
    await link.click();
    await details.getByRole('listitem').getByRole('link').first().click();
    await expect(page).toHaveURL(/[?&]resource=[^&]+&booking=/);
    await page.reload();
    await expect(page.getByRole('dialog').getByRole('heading', { name: t('app.history.title') })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/[?&]resource=[^&]+$/);
    await expect(book).toBeVisible();
    // The keyboard is in it, not on the page behind: Escape closes it too.
    const focused = () => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')));
    await expect.poll(focused).toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    expect(page.url()).toBe(list);
  });
});

test('a loan’s buttons stand in a row, under the comment', async ({ page }, info) => {
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const organization = await germanOrganization(alice, `Loan ${tagOf('en', info)}`, 'en', 'Europe/Berlin');
  await alice.app('POST', '/products/products.equipment', { answers: {} }, organization);
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  const { categories } = await library<{
    categories: { resource_type_id: string; booking_type_id: string; preset: string }[];
  }>('GET', '/plugins/products/equipment');
  const loans = categories.find(({ preset }) => preset === 'loan');
  // Lent now, whenever this runs: open around the clock, holidays too.
  const { calendar_id } = await library<{ calendar_id: string }>('PUT', '/plugins/products/equipment/hours', {
    weeks: [{ days: Object.fromEntries(DAYS.map((day) => [day, [{ start: '00:00', end: '24:00' }]])) }],
  });
  await library('PATCH', `/calendars/${calendar_id}`, { holidays: [] });
  const laptop = await library<{ id: string }>('POST', '/plugins/products/equipment/items', {
    category_id: loans?.resource_type_id,
    name: 'Laptop',
    capacity: 1,
  });
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const made = await library<{ id: string }>('POST', '/bookings', {
    booking_type_id: loans?.booking_type_id,
    start: new Date(hour).toISOString(),
    end: new Date(hour + 48 * 3_600_000).toISOString(),
    resources: [{ resource_id: laptop.id }],
  });
  await page.goto(`/o/${organization}/equipment/bookings?booking=${made.id}`);
  const details = page.getByRole('dialog', { name: 'Laptop', exact: true });
  const boxOf = async (key: string) => {
    const box = await details.getByRole('button', { name: t(key), exact: true }).boundingBox();
    if (!box) throw new Error(`${key} isn’t there`);
    return box;
  };
  await expect(details.getByRole('button', { name: t('app.handover.checkOut'), exact: true })).toBeVisible();
  // Measured again until nothing moves any more: the buttons are read one after the other.
  await expect(async () => {
    const [comment, main, change] = [
      await boxOf('app.approvals.addComment'),
      await boxOf('app.handover.checkOut'),
      await boxOf('app.equipment.change.button'),
    ];
    expect(comment.y + comment.height).toBeLessThanOrEqual(main.y);
    expect(change.y).toBeCloseTo(main.y, 0);
    expect(change.x).toBeLessThan(main.x);
    // The third beside them where it has the room; under them on a narrow phone.
    const cancel = await boxOf('app.booking.cancel');
    if (cancel.width + 8 <= change.x - 24) {
      expect(cancel.y).toBeCloseTo(main.y, 0);
      expect(cancel.x).toBeLessThan(change.x);
    } else expect(cancel.y).toBeGreaterThanOrEqual(main.y + main.height);
  }).toPass({ timeout: 10_000 });

  await test.step('a remark in the item’s details is asked about from the loan’s over them', async () => {
    await library('POST', `/bookings/${made.id}/check-out`, {});
    // What is lent too, not only what is free.
    await page.goto(`/o/${organization}/equipment?all=1`);
    await page.getByRole('main').getByRole('link', { name: 'Laptop', exact: true }).click();
    const item = page.getByRole('dialog').first();
    await item.getByRole('button', { name: t('app.handover.return'), exact: true }).click();
    const remark = item.getByLabel(t('app.equipment.return.problem'), { exact: true });
    await remark.fill('Scratched');
    const steps = () => page.evaluate(() => window.history.go(-2));
    await item.locator(`a[href*="booking=${made.id}"]`).last().click();
    const address = new RegExp(`resource=${laptop.id}&booking=${made.id}$`);
    await expect(page).toHaveURL(address);
    const history = page.getByRole('dialog').getByRole('heading', { name: t('app.history.title') });
    await expect(history).toBeVisible();
    const question = page.getByRole('group', { name: t('app.discard.question') });
    await steps();
    await expect(question).toBeVisible();
    await expect(page).toHaveURL(address);
    await question.getByRole('button', { name: t('app.discard.no') }).click();
    await page.goBack();
    await expect(remark).toBeVisible();
    await expect(remark).toHaveValue('Scratched');
    await page.goForward();
    await expect(page).toHaveURL(address);
    await expect(history).toBeVisible();
    await expect(question).toHaveCount(0);
    await steps();
    await question.getByRole('button', { name: t('app.discard.yes') }).click();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expect(page).toHaveURL(/\/equipment\?[^/]*$/);
    await expect(page).not.toHaveURL(/resource=/);
  });
});
