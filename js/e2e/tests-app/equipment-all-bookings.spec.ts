/**
 * All bookings (M10 spec §6.3), the page of the desk and the admins: a timeline with a row for every item, under the
 * sites and groups of the catalogue's tree. In an organization of its own, open all week, once in English on a desktop,
 * where a time drawn on an item's row is booked for someone else, and once in German on a phone. The bookings are on the
 * next day, so the test doesn't depend on the day or the hour it runs. The category and the search narrow the rows, the
 * file and the feed; a booking opens its details over the page, once also for a double click. An item retired since it
 * was booked has its row on the days it is booked, and takes no new booking.
 */
import { readFile } from 'node:fs/promises';
import { addDays, every, invite, PEOPLE, person, signedIn } from './api';
import { choose } from './controls';
import { drawHours, fits, INSTRUMENT, PLUGIN, pressPlanButton, ROOMS, shop, todayHere, ZONE } from './equipment-plan';
import { expect, test } from './fixtures';
import { RUNS, tagOf } from './products';
import { signIn } from './session';
import { textsOf } from './texts';
import { barOf, treeRows } from './timeline';

const SHELF = 'Tripod';
const GROUP = 'Shelf 1';
const RETIRED = 'Old camera';

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);

    test('All bookings: every item has a row, to book, to look up and to export', async ({ page }, info) => {
      const desktop = run.language === 'en';
      test.skip(desktop && info.project.name !== 'chromium', 'the desktop runs in Chromium');
      test.slow();
      const t = textsOf(run.language);
      const alice = await signedIn(PEOPLE.alice);
      const tag = tagOf(run.language, info);
      const { organization, workspace, site, siteId, rooms, instrument, add, library } = await shop(
        alice,
        `Desk ${tag}`,
        run.language,
      );
      const group = await library<{ id: string }>('POST', `/workspaces/${workspace}/nodes`, {
        label: GROUP,
        parent_id: siteId,
      });
      const shelf = await add(SHELF, 'loan', { parent_id: group.id, capacity: 5 });
      const guest = person(`Guest-${tag}`);
      const guestId = await invite(alice, organization, guest);
      const day = addDays(todayHere(), 1);
      const book = (item: { id: string; type: string | undefined }, hours: [string, string], more: object) =>
        library<{ id: string }>('POST', '/bookings', {
          booking_type_id: item.type,
          start: `${day}T${hours[0]}:00Z`,
          end: `${day}T${hours[1]}:00Z`,
          resources: [{ resource_id: item.id, ...more }],
          booked_for: guestId,
          description: 'Field course',
        });
      const loan = await book(shelf, ['09:00', '14:00'], { amount: 2 });
      await book(rooms[0], ['09:00', '10:00'], {});
      const old = await add(RETIRED, 'instrument', { parent_id: group.id });
      await book(old, ['09:00', '14:00'], {});
      await library('PATCH', `/resources/${old.id}`, { active_until: addDays(todayHere(), -1) });
      const broken = { start: `${day}T08:00:00Z`, end: `${day}T18:00:00Z`, note: 'Lens' };
      await library('POST', `${PLUGIN}/items/${instrument.id}/out-of-service`, broken);

      const button = (key: string) => page.getByRole('main').getByRole('button', { name: t(key), exact: true });
      const query = (name: string) => new URL(page.url()).searchParams.get(name);
      const everything = [site, ...ROOMS, INSTRUMENT, GROUP, SHELF];
      const retired = `${RETIRED}${t('app.equipment.all.retired')}`;
      if (desktop) await page.setViewportSize({ width: 1440, height: 900 }); // where the file and the feed are buttons
      await signIn(page, PEOPLE.alice, t);
      await page.goto(`/o/${organization}/equipment/all`);
      await expect(page.getByRole('heading', { level: 1, name: t('products.equipment.page.all') })).toBeVisible();

      // Every item under its site and group, on today, by the day; a week and a month too. The retired one isn't booked
      // today, so it has no row.
      await expect(treeRows(page)).toHaveText(everything);
      await expect(button('app.equipment.plan.day')).toHaveAttribute('aria-pressed', 'true');
      await fits(page);
      for (const view of ['week', 'month', 'day']) {
        await button(`app.equipment.plan.${view}`).click();
        await expect(button(`app.equipment.plan.${view}`)).toHaveAttribute('aria-pressed', 'true');
        await expect.poll(() => query('view')).toBe(view);
        await fits(page);
      }
      await page.goto(`/o/${organization}/equipment/all?date=${day}`);
      await expect(treeRows(page)).toHaveText([...everything, retired]);
      const bar = barOf(page, loan.id);
      await expect(bar).toContainText(`${desktop ? '2 of 5' : '2 von 5'} · ${guest.name} · Field course`);
      await expect(page.locator('os-timeline')).toContainText(`${t('app.equipment.desk.outOfService')} · Lens`);

      // A booking's details, with one click or a tap; a double click opens them once, and the bar has the focus again.
      const details = page.getByRole('dialog');
      for (const times of desktop ? [1, 2] : [1]) {
        if (!desktop) await bar.tap();
        else if (times === 1) await bar.click();
        else await bar.dblclick();
        await expect(details).toContainText('Field course');
        expect(query('booking')).toBe(loan.id);
        await page.keyboard.press('Escape');
        await expect(details).toHaveCount(0);
        await expect.poll(() => query('booking')).toBeNull();
      }
      if (desktop) await expect(page.locator(`os-timeline [data-event-id="${loan.id}"]:focus`)).toHaveCount(1);

      // A time drawn on an item's row is booked, here for someone else, in the steps of its category; not on the row of
      // one that is retired.
      if (desktop) {
        const refusal = page.getByRole('alert').filter({ hasText: RETIRED });
        await expect(async () => {
          await drawHours(page, retired, 8.3, 8.7);
          await expect(refusal).toBeVisible({ timeout: 1_000 });
        }).toPass({ timeout: 15_000 });
        await expect(page.getByRole('dialog')).toHaveCount(0);
        const dialog = page.getByRole('dialog', { name: t('app.equipment.book.title', { name: ROOMS[1] }) });
        await expect(async () => {
          await drawHours(page, ROOMS[1], 8.3, 8.7);
          await expect(dialog).toBeVisible({ timeout: 1_000 });
        }).toPass({ timeout: 15_000 });
        await expect(refusal).toHaveCount(0);
        await expect(dialog.getByLabel(t('app.equipment.book.for'), { exact: true })).toBeVisible();
        await dialog.getByRole('button', { name: t('app.equipment.book.submit'), exact: true }).click();
        await expect(dialog).toHaveCount(0);
        const found = await every<{ start: string; resources: { resource_id: string }[] }>(
          alice,
          `/bookings?limit=100&workspace_id=${workspace}&from=${day}T00:00:00Z&to=${addDays(day, 1)}T00:00:00Z`,
          organization,
        );
        const made = found.find((booking) => booking.resources[0]?.resource_id === rooms[1].id);
        const time = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, timeStyle: 'short' });
        expect(time.format(new Date(made?.start ?? ''))).toBe('08:15');
      }

      // The file has the bookings the page shows, the retired item's too.
      const saved = async () => {
        const downloading = page.waitForEvent('download');
        await pressPlanButton(page, t, 'ui.csv.export');
        return readFile(await (await downloading).path(), 'utf8');
      };
      expect(await saved()).toContain(RETIRED);

      // Narrowed by a category and by a part of a name; the address keeps both.
      await choose(page.getByLabel(t('app.equipment.find.category'), { exact: true }), { value: shelf.category ?? '' });
      await expect(treeRows(page)).toHaveText([site, GROUP, SHELF]);
      expect(query('category')).toBe(shelf.category);
      await fits(page);

      // The file has what is shown, and the feed too.
      const file = await saved();
      expect(file.trim().split(/\r?\n/)).toHaveLength(2); // the headings, and the loan
      expect(file).toContain(SHELF);
      const subscribe = await pressPlanButton(page, t, 'ui.ics.subscribe');
      await expect(details.getByText(t('app.equipment.all.feedShown'))).toBeVisible();
      await fits(page);
      await page.keyboard.press('Escape');
      await expect(details).toHaveCount(0);
      await expect(subscribe).toBeFocused();

      const search = page.getByRole('searchbox', { name: t('app.equipment.find.name') });
      await search.fill('zeppelin');
      await expect(page.getByText(t('app.equipment.find.none'))).toBeVisible();
      await expect(page.locator('os-timeline')).toHaveCount(0);
      await fits(page);
      await button('app.equipment.find.clear').click();
      await expect(treeRows(page)).toHaveText([...everything, retired]);
      await search.fill('micro');
      await expect(treeRows(page)).toHaveText([site, INSTRUMENT]);
      await page.reload();
      await expect(treeRows(page)).toHaveText([site, INSTRUMENT]);
      await expect(search).toHaveValue('micro');

      // An item's name opens the item.
      await page.locator('os-timeline .os-open-resource', { hasText: INSTRUMENT }).click();
      await expect(details).toContainText(INSTRUMENT);
      expect(query('resource')).toBe(instrument.id);
      await fits(page);
    });
  });
}
