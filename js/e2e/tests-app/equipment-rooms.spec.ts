/**
 * The rooms' timeline (M10 spec §6.3): "Timeline" beside "Calendar" on Rooms shows every meeting room as a row and no
 * other item. In an organization of its own, open all week, once in English on a desktop, where drawing on the second
 * room's row books that room, and once in German on a phone, where "Book" does. The bookings are a day or more ahead,
 * so the test doesn't depend on the day or the hour it runs. The timeline opens in a day; its week draws an hour 12 px
 * wide, and opens at today, in a tab that was in the background while it was drawn too. "Subscribe" on either makes a
 * calendar feed of the rooms it shows, in an organization that has no other product to make one in; what the person
 * booked for someone else is in a feed only when they ask for it, there and on My bookings. One's own booking opens in
 * Equipment's own form with one click or tap, and moving it opens nothing. A room booked every week says which weeks
 * aren't free and takes the others; My bookings cancels one of them, or all that are still to come. "Book" starts with
 * the first hour the room is free.
 */
import type { Locator, Page } from '@playwright/test';
import { inBackground } from '../background';
import { type Api, addDays, every, invite, mondayIn, PEOPLE, person, signedIn } from './api';
import { choose, dayField, expectChosen, expectDay, setTime } from './controls';
import { expect, test } from './fixtures';
import { germanOrganization, RUNS, said, startOfDay, tagOf } from './products';
import { signIn } from './session';
import { textsOf } from './texts';
import { barOf, dayCell, row, treeRows } from './timeline';

const ZONE = 'Europe/Berlin';
const PLUGIN = '/plugins/products/equipment';
const ALL_DAY = [{ start: '00:00', end: '24:00' }];
const WEEK = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, ALL_DAY]));
const ROOMS = ['Ada', 'Turing'] as const;
const INSTRUMENT = 'Microscope';

const todayHere = () => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date());

/** Equipment with two meeting rooms and an instrument at its site, open day and night. */
async function shop(alice: Api, name: string, language: 'en' | 'de') {
  const organization = await germanOrganization(alice, name, language, ZONE);
  await alice.app('POST', '/products/products.equipment', { answers: {} }, organization);
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  const equipment = await library<{
    workspace_id: string;
    categories: { resource_type_id: string; booking_type_id: string; preset: string }[];
  }>('GET', PLUGIN);
  const { calendar_id } = await library<{ calendar_id: string }>('PUT', `${PLUGIN}/hours`, { weeks: [{ days: WEEK }] });
  await library('PATCH', `/calendars/${calendar_id}`, { holidays: [] });
  const nodes = await library<{ id: string; parent_id: string | null; resource_id: string | null; label: string }[]>(
    'GET',
    `/workspaces/${equipment.workspace_id}/nodes`,
  );
  const site = nodes.find((node) => node.parent_id === null && node.resource_id === null);
  if (!site) throw new Error('Equipment has no site');
  const add = async (item: string, preset: string) => {
    const category = equipment.categories.find((found) => found.preset === preset);
    const body = { category_id: category?.resource_type_id, name: item, parent_id: site.id };
    return { id: (await library<{ id: string }>('POST', `${PLUGIN}/items`, body)).id, type: category?.booking_type_id };
  };
  const rooms = [await add(ROOMS[0], 'room'), await add(ROOMS[1], 'room')] as const;
  const instrument = await add(INSTRUMENT, 'instrument');
  return { organization, workspace: equipment.workspace_id, site: site.label, rooms, instrument };
}

/** What stands on the page is no wider than the screen, so nothing scrolls sideways but the timeline itself. */
async function fits(page: Page): Promise<void> {
  const width = page.viewportSize()?.width ?? 0;
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

/** Today's cell of the week, 12 px an hour: all of it on screen, or its first hours where the rows have less room. */
async function showsToday(page: Page): Promise<void> {
  const today = await dayCell(page, todayHere());
  const axis = await page.locator('os-timeline .b-grid-sub-grid-normal').boundingBox();
  if (!axis) throw new Error('no time axis');
  expect(Math.round(today.width)).toBe(288);
  expect(today.x).toBeGreaterThanOrEqual(axis.x - 1);
  expect(today.x + Math.min(today.width, axis.width)).toBeLessThanOrEqual(axis.x + axis.width + 1);
}

/**
 * Draws on `room`'s row in the day view, from `from` to `to`, hours of the morning (8.1 is six minutes past eight),
 * once the timeline stands still: the same place three times in a row, as another day scrolls in.
 */
async function drawHours(page: Page, room: string, from: number, to: number): Promise<void> {
  const hour = page
    .locator('os-timeline .b-sch-header-time-axis-cell')
    .filter({ hasText: new RegExp(`^\\s*${Math.floor(from)} AM\\s*$`) })
    .first();
  let [last, same] = ['', 0];
  let at = { from: 0, to: 0, y: 0 };
  await expect(async () => {
    const [cell, line] = [await hour.boundingBox(), await (await row(page, room)).boundingBox()];
    if (!cell || !line) throw new Error(`no ${room} at ${from} on screen`);
    const x = (time: number) => cell.x + (time - Math.floor(from)) * cell.width;
    at = { from: x(from), to: x(to), y: line.y + line.height / 2 };
    const now = Object.values(at).map(Math.round).join();
    same = now === last ? same + 1 : 1;
    last = now;
    expect(same, 'the timeline still moves').toBeGreaterThanOrEqual(3);
  }).toPass({ intervals: [100], timeout: 10_000 });
  await page.mouse.move(at.from, at.y);
  await page.mouse.down();
  await page.mouse.move(at.to, at.y, { steps: 8 });
  await page.mouse.up();
}

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);

    test('Rooms: a calendar feed is made there, of the rooms that show', async ({ page }, info) => {
      test.skip(run.language === 'en' && info.project.name !== 'chromium', 'the desktop runs in Chromium');
      const t = textsOf(run.language);
      const alice = await signedIn(PEOPLE.alice);
      const { organization, rooms, instrument } = await shop(alice, `Feed ${tagOf(run.language, info)}`, run.language);
      const day = addDays(todayHere(), 2);
      for (const item of [...rooms, instrument]) {
        const [start, end] = [`${day}T09:00:00Z`, `${day}T10:00:00Z`];
        const body = { booking_type_id: item.type, start, end, resources: [{ resource_id: item.id }] };
        await alice.library('POST', '/bookings', body, organization);
      }
      // And one more of the first room, for someone else.
      const bookedFor = await invite(alice, organization, person(`Guest-${tagOf(run.language, info)}`));
      const [start, end] = [`${day}T11:00:00Z`, `${day}T12:00:00Z`];
      const forGuest = { booking_type_id: rooms[0].type, start, end, resources: [{ resource_id: rooms[0].id }] };
      await alice.library('POST', '/bookings', { ...forGuest, booked_for: bookedFor }, organization);

      /** How many bookings the calendar at the address shown has. */
      const inCalendar = async () => {
        const address = page.getByRole('textbox', { name: t('ui.ics.address') });
        await expect(address).toHaveValue(/\.ics$/);
        const calendar = await (await page.request.get(await address.inputValue())).text();
        return calendar.match(/^BEGIN:VEVENT/gm)?.length ?? 0;
      };
      const product = t('products.equipment.name');
      const [rows, own] = [t('products.equipment.page.calendar'), t('products.equipment.page.bookings')];
      const settings = `/o/${organization}/settings/panels/ics.feeds`;
      const feeds = page.locator('.settings-panel .os-ics-feed');
      const names = feeds.locator('.os-ics-feed-name');

      // The feeds' settings make those of this product's pages in a dialog over their list: of all rooms, and one's own.
      await signIn(page, PEOPLE.alice, t);
      await page.goto(settings);
      await expect(page.getByText(t('ui.ics.feeds_none'), { exact: true })).toBeVisible();
      const places = page.getByRole('list', { name: t('app.settings.feeds.make') }).getByRole('button');
      await expect(places).toHaveText(
        [rows, own].map((name) => t('app.settings.feeds.place', { product, page: name })),
      );
      for (const [at, name, says, bookings] of [
        [0, rows, t('app.equipment.rooms.feedRooms'), 2],
        [1, own, t('app.equipment.bookings.feed'), 3],
      ] as const) {
        const asked = page.getByRole('dialog', { name: t('ui.ics.title') });
        // Nothing is made, and the button has the focus again: by Escape, and by "Cancel".
        await places.nth(at).click();
        await expect(asked.getByRole('textbox', { name: t('ui.name') })).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(places.nth(at)).toBeFocused();
        await places.nth(at).click();
        await asked.getByRole('button', { name: t('ui.cancel'), exact: true }).click();
        await expect(places.nth(at)).toBeFocused();
        await expect(feeds).toHaveCount(at);

        await places.nth(at).click();
        await expect(asked.getByText(says)).toBeVisible();
        await expect(asked.getByRole('textbox', { name: t('ui.name') })).toHaveValue(name);
        await fits(page);
        await page.keyboard.press('Enter'); // the name's field has the focus
        await expect(page.getByRole('textbox', { name: t('ui.ics.address') })).toBeFocused();
        await fits(page);
        expect(await inCalendar()).toBe(bookings);
        await expect(feeds).toHaveCount(at + 1); // under the dialog
        await page
          .getByRole('dialog')
          .getByRole('button', { name: t('ui.close'), exact: true })
          .first()
          .click();
        await expect(page.getByText(t('app.settings.feeds.made', { name }))).toBeVisible();
        await expect(names).toHaveText([rows, own].slice(0, at + 1));
        await expect(feeds.nth(at).getByRole('button', { name: t('ui.ics.rotate'), exact: true })).toBeFocused();
        await expect(page.getByRole('textbox', { name: t('ui.ics.address') })).toHaveCount(0);
        expect(new URL(page.url()).pathname).toBe(settings);
      }
      await page.goto(`/o/${organization}/equipment/calendar`);

      /**
       * Makes a feed on `view` with what the dialog offers, and with those Alice entered for others when `entered`: its
       * name, and how many bookings it has.
       */
      const made = async (view: 'os-calendar' | 'os-timeline', says: string, entered = false) => {
        await expect(page.locator(view)).toBeVisible();
        // Beside "Book": alone in the view's own toolbar, it would take a line from the rooms.
        const buttons = page.locator('[data-page-actions] button');
        await expect(buttons).toHaveText([t('ui.ics.subscribe'), t('app.equipment.rooms.book')]);
        await expect(page.locator(`${view} .os-toolbar`)).toBeHidden();
        await buttons.first().click();
        const dialog = page.getByRole('dialog', { name: t('ui.ics.title') });
        await expect(dialog.getByText(says)).toBeVisible();
        await fits(page);
        const name = await dialog.getByRole('textbox', { name: t('ui.name') }).inputValue();
        const mine = dialog.getByRole('checkbox', { name: t('ui.ics.mine') });
        const others = dialog.getByRole('checkbox', { name: t('ui.ics.entered') });
        await expect(mine).toBeChecked();
        await expect(others).not.toBeChecked();
        await mine.uncheck(); // everyone's have those for others
        await expect(others).toBeDisabled();
        await mine.check();
        if (entered) await others.check();
        await dialog.getByRole('button', { name: t('ui.ics.create'), exact: true }).click();
        const bookings = await inCalendar();
        await page
          .getByRole('dialog')
          .getByRole('button', { name: t('ui.close'), exact: true })
          .click();
        await expect(buttons.first()).toBeFocused();
        return { name, bookings };
      };
      expect(await made('os-calendar', t('app.equipment.rooms.feedRoom', { room: ROOMS[0] }))).toEqual({
        name: ROOMS[0],
        bookings: 1,
      });
      await page.getByRole('button', { name: t('app.equipment.rooms.timeline'), exact: true }).click();
      const everyRoom = t('app.equipment.rooms.feedRooms');
      expect(await made('os-timeline', everyRoom, true)).toEqual({ name: rows, bookings: 3 });

      // My bookings has one of the person's own, whatever they book: the instrument's too, which is in no room's feed.
      await page.goto(`/o/${organization}/equipment/bookings`);
      for (const entered of [false, true]) {
        await page
          .getByRole('main')
          .getByRole('button', { name: t('ui.ics.subscribe'), exact: true })
          .click();
        const asked = page.getByRole('dialog', { name: t('ui.ics.title') });
        await expect(asked.getByText(t('app.equipment.bookings.feed'))).toBeVisible();
        const others = asked.getByRole('checkbox', { name: t('ui.ics.entered') });
        await expect(others).not.toBeChecked();
        if (entered) await others.check();
        await fits(page);
        await asked.getByRole('button', { name: t('ui.ics.create'), exact: true }).click();
        await expect(page.getByRole('textbox', { name: t('ui.ics.address') })).toBeFocused();
        await fits(page);
        expect(await inCalendar()).toBe(entered ? 4 : 3);
        await page
          .getByRole('dialog')
          .getByRole('button', { name: t('ui.close'), exact: true })
          .click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }

      // The list says which feeds have certain rooms only, and whose bookings each has.
      await page.goto(settings);
      await expect(names).toHaveText([rows, own, ROOMS[0], rows, own, own]);
      const facts = page.locator('.settings-panel .os-ics-feed-meta');
      const whose = { own: ` · ${t('ui.ics.mine')} · `, entered: ` · ${t('ui.ics.feeds_entered')} · ` };
      await expect(facts.nth(2)).toContainText(` · ${t('ui.ics.feeds_only', { names: ROOMS[0] })}${whose.own}`);
      const both = t('ui.ics.feeds_only', { names: ROOMS.join(', ') });
      await expect(facts.nth(0)).toContainText(` · ${both}${whose.own}`);
      await expect(facts.nth(1)).toContainText(`${product}${whose.own}`);
      await expect(facts.nth(3)).toContainText(` · ${both}${whose.entered}`);
      await expect(facts.nth(4)).toContainText(`${product}${whose.own}`);
      await expect(facts.nth(5)).toContainText(`${product}${whose.entered}`);
      await fits(page);
    });

    test('Rooms: the timeline shows every room and books the one whose row it is', async ({ page }, info) => {
      const desktop = run.language === 'en';
      test.skip(desktop && info.project.name !== 'chromium', 'the desktop runs in Chromium');
      test.slow();
      const t = textsOf(run.language);
      const alice = await signedIn(PEOPLE.alice);
      const { organization, workspace, site, rooms } = await shop(
        alice,
        `Rooms ${tagOf(run.language, info)}`,
        run.language,
      );
      const button = (key: string) => page.getByRole('main').getByRole('button', { name: t(key), exact: true });
      const timeline = button('app.equipment.rooms.timeline');
      await signIn(page, PEOPLE.alice, t);
      await page.goto(`/o/${organization}/equipment/calendar`);

      // The calendar at first; the timeline has a row for each room, under its site, and none for the instrument.
      await expect(page.locator('os-calendar')).toBeVisible();
      await expect(timeline).toHaveAttribute('aria-pressed', 'false');
      await timeline.click();
      await expect(page).toHaveURL(/[?&]show=timeline(&|$)/);
      await expect(page.locator('os-calendar')).toHaveCount(0);
      await expect(treeRows(page)).toHaveText([site, ...ROOMS]);
      await fits(page);

      // It opens in a day, which nobody picked: the calendar keeps its own.
      const [aDay, aWeek] = [button('app.equipment.rooms.day'), button('app.equipment.rooms.week')];
      await expect(aDay).toHaveAttribute('aria-pressed', 'true');
      await page.waitForTimeout(500); // as long as the timeline takes to say that it moved
      expect(new URL(page.url()).searchParams.get('view')).toBeNull();
      await button('app.equipment.rooms.calendar').click();
      await expect(desktop ? aWeek : aDay).toHaveAttribute('aria-pressed', 'true');
      await timeline.click();
      await expect(aDay).toHaveAttribute('aria-pressed', 'true');

      // A week, its day named by no address: today is on screen, and the address keeps no other day.
      await aWeek.click();
      await expect(async () => showsToday(page)).toPass({ timeout: 10_000 });
      await page.waitForTimeout(500);
      expect(new URL(page.url()).searchParams.get('date') ?? todayHere()).toBe(todayHere());

      const day = addDays(todayHere(), 1);
      await button('app.equipment.rooms.day').click();
      await button('app.equipment.rooms.forward').click();
      await expect(page).toHaveURL(new RegExp(`date=${day}`));
      const dialog = page.getByRole('dialog', { name: t('app.equipment.book.title', { name: ROOMS[1] }) });
      if (desktop) {
        // 08:18–08:42 on the second room's row, in the category's 15-minute steps: 08:15–08:45.
        await expect(async () => {
          await drawHours(page, ROOMS[1], 8.3, 8.7);
          await expect(dialog).toBeVisible({ timeout: 1_000 });
        }).toPass({ timeout: 15_000 });
      } else {
        // A phone has room for a few hours: those from the opening on, not the night.
        const eight = page.locator('os-timeline .b-sch-header-time-axis-cell').filter({ hasText: /^\s*0?8(:00)?\s*$/ });
        await expect(eight.first()).toBeInViewport({ ratio: 0.9 });
        const room = page.getByLabel(t('app.equipment.rooms.room'), { exact: true });
        await choose(room, { value: rooms[1].id });
        await expectChosen(room, { value: rooms[1].id });
        await button('app.equipment.rooms.book').click();
      }
      await dialog.getByRole('button', { name: t('app.equipment.book.submit'), exact: true }).click();
      await expect(dialog).toHaveCount(0);
      const from = todayHere();
      const [made] = await every<{ id: string; start: string; resources: { resource_id: string }[] }>(
        alice,
        `/bookings?limit=100&workspace_id=${workspace}&from=${from}T00:00:00Z&to=${addDays(from, 7)}T00:00:00Z`,
        organization,
      );
      expect(made?.resources.map((item) => item.resource_id)).toEqual([rooms[1].id]);
      const time = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, timeStyle: 'short' });
      expect(time.format(new Date(made?.start ?? ''))).toBe(desktop ? '08:15' : '09:00');
      if (desktop) {
        const bar = barOf(page, made?.id ?? '');
        await expect(bar).toBeVisible();
        // Half an hour of a week has no room for a name: the pointer beside the bar gets it, here whose booking it is.
        await aWeek.click();
        const tip = page.locator('os-timeline .b-sch-event-tooltip');
        await expect(async () => {
          const found = await bar.boundingBox();
          if (!found || found.width > 8) throw new Error('not in the week yet');
          const [x, y] = [found.x + found.width / 2, found.y + found.height / 2];
          await page.mouse.move(x, y - 60);
          await page.mouse.move(x + 7, y);
          await expect(tip).toContainText(PEOPLE.alice.name, { timeout: 1_000 });
        }).toPass({ timeout: 15_000 });
        await expect(tip).toContainText('8:15 – 8:45 AM');
      }

      // The page opens the way it was left: by its address, and without one by what the browser remembers.
      await page.reload();
      await expect(treeRows(page)).toHaveText([site, ...ROOMS]);
      await page.goto(`/o/${organization}/equipment/calendar`);
      await expect(treeRows(page)).toHaveText([site, ...ROOMS]);
      await expect(timeline).toHaveAttribute('aria-pressed', 'true');
      await fits(page);
    });
  });
}

/** `part`'s middle, and where it ends, once it is on screen and stands still. */
async function still(part: Locator): Promise<{ x: number; y: number; right: number; bottom: number }> {
  let last = '';
  let same = 0;
  let at = { x: 0, y: 0, right: 0, bottom: 0 };
  await part.scrollIntoViewIfNeeded();
  await expect(async () => {
    const box = await part.boundingBox();
    if (!box) throw new Error('not on screen');
    at = {
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
      right: box.x + box.width,
      bottom: box.y + box.height,
    };
    const now = Object.values(at).map(Math.round).join();
    same = now === last ? same + 1 : 1;
    last = now;
    expect(same, 'it still moves').toBeGreaterThanOrEqual(3);
  }).toPass({ intervals: [100], timeout: 10_000 });
  return at;
}

async function dragTo(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}

for (const show of ['calendar', 'timeline'] as const) {
  test(`Rooms: one’s own booking opens to change with one click, and moving it opens nothing, on the ${show}`, async ({
    page,
  }, info) => {
    test.skip(info.project.name !== 'chromium', 'a mouse');
    const alice = await signedIn(PEOPLE.alice);
    const { organization, rooms } = await shop(alice, `Change ${show} ${tagOf('en', info)}`, 'en');
    const day = addDays(todayHere(), 1);
    const at = (time: string) => new Date(`${day}T${time}:00Z`).toISOString();
    const book = (start: string, end: string, more: object = {}) =>
      alice.library<{ id: string }>(
        'POST',
        '/bookings',
        {
          booking_type_id: rooms[0].type,
          start: at(start),
          end: at(end),
          resources: [{ resource_id: rooms[0].id }],
          ...more,
        },
        organization,
      );
    const made = await book('09:00', '10:00', { description: 'Team sync' });
    const both = await book('14:00', '15:00', {
      description: 'Two rooms',
      resources: rooms.map((room) => ({ resource_id: room.id })),
    });
    const stored = () =>
      alice.library<{ start: string; end: string; description: string }>(
        'GET',
        `/bookings/${made.id}`,
        undefined,
        organization,
      );
    const t = textsOf('en');
    await signIn(page, PEOPLE.alice, t);
    await page.goto(`/o/${organization}/equipment/calendar?show=${show}&view=day&date=${day}`);
    const entryOf = (id: string) =>
      show === 'timeline'
        ? barOf(page, id).first()
        : page.locator(`os-calendar .b-cal-event-wrap[data-event-id="${id}"]`).first();
    const entry = entryOf(made.id);
    const dialog = page.getByRole('dialog', { name: t('app.equipment.change.title') });
    const focused = () =>
      page.evaluate((tag) => {
        const inside = document.querySelector(tag)?.shadowRoot?.activeElement;
        return inside?.closest('[data-event-id]')?.getAttribute('data-event-id') ?? null;
      }, `os-${show}`);

    // One click opens it; Escape closes it, and the entry has the focus again.
    await still(entry);
    await entry.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect.poll(focused).toBe(made.id);

    // Of a double click, the first opens it and the second presses nothing in it.
    const { x, y } = await still(entry);
    await page.mouse.dblclick(x, y, { delay: 20 });
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(600);
    await expect(dialog).toHaveCount(1);
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await dialog.getByRole('button', { name: t('app.cancel'), exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // Moved and made longer with the mouse: it is saved, and no form opens.
    const saved = () =>
      page.waitForResponse((answer) => answer.request().method() === 'PATCH').then((answer) => answer.status());
    const hour = show === 'timeline' ? { x: 60, y: 0 } : { x: 0, y: 60 };
    const from = await still(entry);
    const moved = saved();
    await dragTo(page, from, { x: from.x + hour.x, y: from.y + hour.y });
    expect(await moved).toBe(200);
    const later = await stored();
    expect(Date.parse(later.start)).toBeGreaterThan(Date.parse(at('09:00')));
    const edge = await still(entry);
    const longer = saved();
    const end = show === 'timeline' ? { x: edge.right - 1, y: edge.y } : { x: edge.x, y: edge.bottom - 2 };
    await dragTo(page, end, { x: end.x + hour.x / 2, y: end.y + hour.y / 2 });
    expect(await longer).toBe(200);
    expect(Date.parse((await stored()).end)).toBeGreaterThan(Date.parse(later.end));
    await page.waitForTimeout(600);
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Changed in the form: the page says so, and the entry has the new note.
    await still(entry);
    await entry.click();
    // What the check answers has its room from the start: the buttons under it stay where they are.
    const answer = dialog.getByRole('status');
    const button = dialog.getByRole('button', { name: t('app.equipment.change.submit'), exact: true });
    await expect(answer).toHaveText(/^Change the day or the time to see/);
    await page.waitForTimeout(400); // the dialog has come up
    const place = await button.boundingBox();
    const until = dialog.getByLabel(t('app.equipment.book.to'), { exact: true });
    await setTime(until, '13:00');
    await expect(answer).toHaveText(t('app.equipment.book.free'));
    expect(await button.boundingBox()).toEqual(place);
    await dialog.getByLabel(t('app.equipment.book.note'), { exact: true }).fill('Board');
    await dialog.getByRole('button', { name: t('app.equipment.change.submit'), exact: true }).click();
    await expect(page.getByText(t('app.equipment.change.done'))).toBeVisible();
    await expect(dialog).toHaveCount(0);
    expect((await stored()).description).toBe('Board');
    await expect(entry).toContainText('Board');

    // One of two rooms has more than Equipment's form shows: the library's own opens, with one click too.
    const two = entryOf(both.id);
    const middle = await still(two);
    await page.mouse.dblclick(middle.x, middle.y, { delay: 20 });
    const form = page.locator(`os-${show} os-booking-form`);
    await expect(form.locator('h2')).toBeVisible();
    await page.waitForTimeout(600);
    await expect(form.locator('h2')).toBeVisible();
    await expect(dialog).toHaveCount(0);
  });
}

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);

    test('Rooms: a room booked every week takes the weeks that are free, and is cancelled one by one or whole', async ({
      page,
    }, info) => {
      test.skip(run.language === 'en' && info.project.name !== 'chromium', 'the desktop runs in Chromium');
      const { language } = run;
      const t = textsOf(language);
      const alice = await signedIn(PEOPLE.alice);
      const { organization, rooms } = await shop(alice, `Weekly ${tagOf(language, info)}`, language);
      const day = addDays(todayHere(), 2);
      const [room] = rooms;
      const body = { booking_type_id: room.type, resources: [{ resource_id: room.id }] };
      // Two of the weeks are taken, from 7 to 12.
      for (const week of [1, 2]) {
        const midnight = Date.parse(startOfDay(addDays(day, 7 * week), ZONE));
        const at = (hour: number) => new Date(midnight + hour * 3_600_000).toISOString();
        await alice.library('POST', '/bookings', { ...body, start: at(7), end: at(12) }, organization);
      }
      const stored = async () =>
        (
          await alice.library<{ items: { series_id: string | null; status: string; start: string }[] }>(
            'GET',
            `/bookings?mine=true&limit=100&from=${new Date().toISOString()}&to=${startOfDay(addDays(day, 100), ZONE)}`,
            undefined,
            organization,
          )
        ).items.filter((booking) => booking.series_id !== null);

      await signIn(page, PEOPLE.alice, t);
      await page.goto(`/o/${organization}/equipment/calendar?view=day&date=${day}`);
      await page.getByRole('button', { name: t('app.equipment.rooms.book'), exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText(t('app.equipment.book.free'))).toBeVisible();
      await choose(dialog.getByLabel(t('app.equipment.repeat.label'), { exact: true }), { value: 'weekly' });
      await expectDay(dayField(dialog, t('app.equipment.repeat.until')), addDays(day, 56));
      const book = dialog.getByRole('button', { name: /^(Book the other 7|Die anderen 7 buchen)$/ });
      await expect(dialog.getByRole('status').filter({ hasText: /2 (of|von) 9/ })).toBeVisible();
      await fits(page);
      // On a phone "Repeat" is the browser's own list, which cuts a choice that has no room.
      const cut = await dialog.locator('select[name="repeat"]').evaluateAll((lists) =>
        lists.flatMap((list) => {
          const style = getComputedStyle(list);
          const pen = document.createElement('canvas').getContext('2d');
          if (!pen) throw new Error('no canvas');
          pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const room = list.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
          return [...list.querySelectorAll('option')]
            .map((option) => option.label)
            .filter((label) => pen.measureText(label).width > room);
        }),
      );
      expect(cut).toEqual([]);
      await book.click();
      await expect(dialog).toHaveCount(0);
      await expect(said(page, '7')).toContainText(ROOMS[0]);
      expect(await stored()).toHaveLength(7);
      await page.getByRole('link', { name: t('app.equipment.repeat.open') }).click();
      await expect(page).toHaveURL(/[?&]series=/);
      await expect(dialog.getByRole('button', { name: t('app.series.cancel') })).toBeVisible();

      await page.goto(`/o/${organization}/equipment/bookings`);
      const repeating = page.getByRole('listitem').filter({ hasText: t('app.my.repeats') });
      await expect(repeating).toHaveCount(7);
      const cancelled = async () => (await stored()).filter((booking) => booking.status === 'cancelled').length;
      await repeating
        .nth(1)
        .getByRole('button', { name: t('app.booking.cancel') })
        .click();
      await dialog.getByRole('button', { name: t('app.my.cancelOne') }).click();
      await expect(dialog).toHaveCount(0);
      expect(await cancelled()).toBe(1);
      await repeating
        .nth(2)
        .getByRole('button', { name: t('app.booking.cancel') })
        .click();
      await dialog.getByRole('button', { name: t('app.my.cancelAll') }).click();
      await expect(page.getByText(t('app.my.cancelledAll'))).toBeFocused();
      expect(await cancelled()).toBe(7);
      await expect(repeating.getByRole('button', { name: t('app.booking.cancel') })).toHaveCount(0);
      await fits(page);
    });
  });
}

test('"Book" and a room’s details start with the first hour that is free on the day shown', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'the desktop runs in Chromium');
  const alice = await signedIn(PEOPLE.alice);
  const { organization, rooms } = await shop(alice, `Free ${tagOf('en', info)}`, 'en');
  const t = textsOf('en');
  const day = mondayIn(1);
  const at = (hours: number) => new Date(Date.parse(startOfDay(day, ZONE)) + hours * 3_600_000).toISOString();
  // Open day and night, a day to come starts at 9:00, which is booked.
  await alice.library(
    'POST',
    '/bookings',
    {
      booking_type_id: rooms[0].type,
      start: at(9),
      end: at(10.5),
      resources: [{ resource_id: rooms[0].id }],
    },
    organization,
  );
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/equipment/calendar?show=timeline&view=day&date=${day}`);
  await page.getByRole('button', { name: t('app.equipment.rooms.book'), exact: true }).click();
  const form = page.getByRole('dialog', { name: `Book ${ROOMS[0]}`, exact: true });
  await expectDay(dayField(form, t('app.equipment.book.from')), '10:30');
  await form.getByRole('button', { name: t('app.cancel'), exact: true }).click();
  await page.locator('os-timeline .os-open-resource').getByText(ROOMS[0], { exact: true }).click();
  const details = page.getByRole('dialog', { name: ROOMS[0], exact: true });
  await expectDay(dayField(details, t('app.equipment.find.startDay')), day);
  await expectDay(dayField(details, t('app.equipment.find.startTime')), '10:30');
});

test('"Book" on the workspace’s page starts with a type the person can book, under one heading', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chromium', 'the desktop runs in Chromium');
  const alice = await signedIn(PEOPLE.alice);
  const { organization, workspace, rooms } = await shop(alice, `Book ${tagOf('en', info)}`, 'en');
  const t = textsOf('en');
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/w/${workspace}?view=timeline&book=${rooms[1].id}`);
  const dialog = page.getByRole('dialog', { name: t('app.workspace.newBooking') });
  const type = dialog.locator('select[name="type"]');
  await expect(type).toBeVisible();
  await expect(type.locator('option', { hasText: 'Maintenance' })).toHaveCount(1); // it can still be picked
  await expect(type.locator('option:checked')).not.toHaveText('Maintenance');
  await expect(dialog.getByRole('checkbox', { name: ROOMS[1] })).toBeChecked();
  await expect(dialog.getByRole('heading', { name: t('app.workspace.newBooking') })).toHaveCount(1);
  await page.waitForTimeout(500); // the marks come with a read of their own
  await expect(dialog.getByText('not allowed for this person')).toHaveCount(0);
});

/** How high `part` is, in whole pixels, and its corner. */
const boxOf = (part: Locator) =>
  part.first().evaluate((element) => {
    const { borderTopLeftRadius } = getComputedStyle(element);
    return `${Math.round(element.getBoundingClientRect().height)} px, corner ${borderTopLeftRadius}`;
  });

test('the timeline’s controls and the booking form are as high and round as the app’s own', async ({ page }, info) => {
  test.skip(!['chromium', 'mobile-safari'].includes(info.project.name), 'a mouse and a finger');
  const alice = await signedIn(PEOPLE.alice);
  const { organization, workspace, rooms } = await shop(alice, `Look ${tagOf('en', info)}`, 'en');
  const t = textsOf('en');
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/w/${workspace}?view=timeline&book=${rooms[0].id}`);
  const same = info.project.name === 'chromium' ? '36 px, corner 8px' : '44 px, corner 8px';
  const dialog = page.getByRole('dialog', { name: t('app.workspace.newBooking') });
  const form = dialog.locator('os-booking-form');
  await expect(form.locator('select[name="type"]')).toBeVisible();
  for (const part of ['select[name="type"]', '.osf-date .b-field-inner', '[name="save"]'])
    expect(await boxOf(form.locator(part)), part).toBe(same);
  await form.locator('[name="close"]').click();
  await expect(dialog).toHaveCount(0);

  await expect(treeRows(page).first()).toBeVisible();
  const book = page.getByRole('main').getByRole('button', { name: t('app.workspace.newBooking'), exact: true });
  expect(await boxOf(book)).toBe(same);
  const toolbar = page.locator('os-timeline .os-toolbar');
  const more = toolbar.locator('.os-toolbar-more');
  if (await more.isVisible()) {
    expect(await boxOf(more)).toBe(same);
    await more.click();
  }
  for (const name of ['today', 'back', 'filter'])
    expect(await boxOf(toolbar.locator(`button[name="${name}"]`)), name).toBe(same);
  expect(await boxOf(toolbar.locator('select')), 'the views').toBe(same);
  await toolbar.locator('button[name="filter"]').click();
  expect(await boxOf(page.locator('os-timeline .os-filter-panel [type="search"]')), 'the search').toBe(same);
});

/** The window a tab in the background is drawn in; without a size, the one it's shown in. */
const TABS: { title: string; size?: { width: number; height: number } }[] = [
  { title: 'in a tab in the background' },
  { title: 'in a tab in the background, in a smaller window', size: { width: 1100, height: 700 } },
  { title: 'in a tab in the background, its window without a size yet', size: { width: 1, height: 1 } },
];

for (const tab of TABS) {
  test.describe(tab.title, () => {
    test.use({ locale: 'en-US', viewport: { width: 1400, height: 800 } });

    test('Rooms: the week shows today once the tab is in front', async ({ page }, info) => {
      test.skip(info.project.name !== 'chromium', 'the desktop runs in Chromium');
      const alice = await signedIn(PEOPLE.alice);
      const { organization } = await shop(alice, `Background ${TABS.indexOf(tab)} ${tagOf('en', info)}`, 'en');
      await signIn(page, PEOPLE.alice, textsOf('en'));
      const toFront = await inBackground(page, tab.size);
      await page.goto(`/o/${organization}/equipment/calendar?show=timeline&view=week`);
      // By the clock: a page in the background gets no frames. The rows are Bryntum's, in the element's shadow root.
      await expect.poll(() => treeRows(page).count()).toBeGreaterThan(0);
      await page.waitForTimeout(1_000);
      await toFront();
      await expect(async () => showsToday(page)).toPass({ timeout: 10_000 });
      await page.waitForTimeout(500);
      await showsToday(page);
      // The address may name the day the week opens at, never one of another week.
      const named = new URL(page.url()).searchParams.get('date') ?? todayHere();
      expect(Math.abs(Date.parse(named) - Date.parse(todayHere())) / 86_400_000, named).toBeLessThan(7);
    });
  });
}
