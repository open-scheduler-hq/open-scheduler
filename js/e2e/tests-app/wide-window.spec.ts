/**
 * The lists people work with in a very wide window and on a laptop: they take the page's width, as People's does; a
 * list with room for it has two lines or more beside each other, and what belongs together stands side by side. Requests
 * stay under each other, with Approve in one place all the way down.
 */
import type { Locator } from '@playwright/test';
import { addDays, mondayIn, PEOPLE, signedIn } from './api';
import { expect, test } from './fixtures';
import { germanOrganization } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
test.use({ locale: 'en-US' });

const boxOf = async (part: Locator) => {
  const box = await part.boundingBox();
  if (!box) throw new Error('not on the page');
  return { ...box, right: box.x + box.width };
};

test('Lists take a wide window’s width, their lines beside each other, and requests stay under each other', async ({
  page,
}) => {
  const alice = await signedIn(PEOPLE.alice);
  const org = await germanOrganization(alice, 'Wide window', 'en', 'UTC');
  await alice.app('POST', '/products/products.equipment', { answers: {} }, org);
  const library = <R>(method: string, path: string, body?: unknown) => alice.library<R>(method, path, body, org);
  const { categories } = await library<{
    categories: { resource_type_id: string; booking_type_id: string; preset: string }[];
  }>('GET', '/plugins/products/equipment');
  const loan = categories.find((category) => category.preset === 'loan');
  await library('PATCH', `/booking-types/${loan?.booking_type_id}`, { approval: 'required' });
  const day = addDays(mondayIn(2), 1);
  for (const name of ['Camera', 'Laser distance meter', 'Projector']) {
    const item = await library<{ id: string }>('POST', '/plugins/products/equipment/items', {
      category_id: loan?.resource_type_id,
      name,
    });
    await library('POST', '/bookings', {
      booking_type_id: loan?.booking_type_id,
      start: `${day}T09:00:00Z`,
      end: `${day}T10:00:00Z`,
      booked_for: alice.userId,
      resources: [{ resource_id: item.id }],
    });
  }
  await signIn(page, PEOPLE.alice, t);
  const main = page.getByRole('main').last();

  for (const width of [2560, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const wide = width > 2000;
    /** From the list's end to the window's: the page's own edge. */
    const reaches = async (list: Locator) => expect(width - (await boxOf(list)).right).toBeLessThanOrEqual(48);

    await page.goto(`/o/${org}/admin/members`);
    await reaches(main.getByRole('table').first());

    await page.goto(`/o/${org}/equipment/bookings`);
    const lines = main
      .getByRole('listitem')
      .filter({ has: page.getByRole('link', { name: /Camera|Laser|Projector/ }) });
    await expect(lines).toHaveCount(3);
    await reaches(lines.first().locator('..')); // their list
    const [first, second] = [await boxOf(lines.nth(0)), await boxOf(lines.nth(1))];
    expect(first.width).toBeLessThan(1200);
    // They share the hairline between them.
    if (wide) expect(second.x).toBeGreaterThanOrEqual(Math.floor(first.right) - 1);
    else expect(second.y).toBeGreaterThan(first.y);

    await page.goto(`/o/${org}/approvals`);
    const requests = main.locator('li.decision');
    await expect(requests).toHaveCount(3);
    await reaches(requests.first());
    const approve = requests.getByRole('button', { name: t('app.approvals.approve'), exact: true });
    const [one, two] = [await boxOf(approve.nth(0)), await boxOf(approve.nth(1))];
    expect(two.x).toBe(one.x);
    expect(two.y).toBeGreaterThan(one.y);

    await page.goto(`/o/${org}/equipment/catalogue`);
    const [items, kinds] = [
      await boxOf(main.getByRole('region', { name: t('app.equipment.admin.items'), exact: true })),
      await boxOf(main.getByRole('region', { name: t('app.equipment.catalogue.categories'), exact: true })),
    ];
    if (wide) expect(kinds.x).toBeGreaterThan(items.right);
    else expect(kinds.y).toBeGreaterThan(items.y + items.height);
    await reaches(main.getByRole('table'));
  }
});
