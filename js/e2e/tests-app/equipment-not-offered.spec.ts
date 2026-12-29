/**
 * An item that takes no new bookings (M10 spec §6.3): a room retired since it was booked has its row on All bookings and
 * on Rooms' timeline only while something is booked in it. A time drawn there, another room's booking dropped there, and
 * a later end are refused with a sentence before anything is asked; what is booked there can be shorter, earlier, and in
 * another room. "Book" refuses a day past a room's last one too. Its note stays whole in a large text. In an
 * organization of its own, open day and night, on the next day.
 */
import { addDays, PEOPLE, signedIn } from './api';
import { dragTo, drawHours, PLUGIN, ROOMS, shop, still, todayHere, ZONE } from './equipment-plan';
import { expect, test } from './fixtures';
import { tagOf } from './products';
import { signIn } from './session';
import { textsOf } from './texts';
import { barOf, treeRows } from './timeline';

const HALL = 'Old hall';

for (const [name, path] of [
  ['All bookings', 'equipment/all?'],
  ['Rooms', 'equipment/calendar?show=timeline&view=day&'],
] as const) {
  test(`${name}: nothing new is dropped or drawn on a retired room’s row, and what is there can go`, async ({
    page,
  }, info) => {
    test.skip(info.project.name !== 'chromium', 'a mouse');
    test.slow();
    const t = textsOf('en');
    const alice = await signedIn(PEOPLE.alice);
    const { organization, rooms, add, library } = await shop(alice, `${name} ${tagOf('en', info)}`, 'en');
    const day = addDays(todayHere(), 1);
    const hall = await add(HALL, 'room');
    const book = (room: string, start: string, end: string) =>
      library<{ id: string }>('POST', '/bookings', {
        booking_type_id: hall.type,
        start: `${day}T${start}:00Z`,
        end: `${day}T${end}:00Z`,
        resources: [{ resource_id: room }],
      });
    const meeting = await book(rooms[0].id, '08:00', '10:00');
    const left = await book(hall.id, '08:00', '10:00');
    await library('PATCH', `/resources/${hall.id}`, { active_until: addDays(todayHere(), -1) });
    const stored = async (id: string) => {
      const found = await library<{
        start: string;
        end: string;
        version: number;
        resources: { resource_id: string }[];
      }>('GET', `/bookings/${id}`);
      const [start, end] = [Date.parse(found.start), Date.parse(found.end)];
      return { version: found.version, room: found.resources[0]?.resource_id, start, end };
    };

    await signIn(page, PEOPLE.alice, t);
    await page.goto(`/o/${organization}/${path}date=${day}`);
    const hallRow = `${HALL}${t('app.equipment.plan.retired')}`;
    await expect(treeRows(page).filter({ hasText: HALL })).toHaveText(hallRow);
    const refusal = page.getByRole('alert').filter({ hasText: `${HALL} takes no bookings after ` });
    const question = page.locator('os-timeline dialog.os-dialog');
    const asked = question.locator('.os-dialog-body p');
    const saves = () =>
      page.waitForResponse((answer) => answer.request().method() === 'PATCH').then((answer) => answer.status());

    // Drawn there, and dropped there from Ada's row: refused, nothing is asked, and the bar goes back.
    await drawHours(page, hallRow, 8.3, 8.7);
    await expect(refusal).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.reload();
    const [mine, theirs] = [barOf(page, meeting.id), barOf(page, left.id)];
    const [from, there] = [await still(mine), await still(theirs)];
    const before = await stored(meeting.id);
    await dragTo(page, from, { x: from.x, y: there.y });
    await expect(refusal).toBeVisible();
    await expect(question).toHaveCount(0);
    expect(await still(mine)).toMatchObject({ x: from.x });
    expect(await stored(meeting.id)).toEqual(before);

    // The one booked there ends no later than it did: neither moved on in its row, nor by its edge.
    const at = await still(theirs);
    const untouched = await stored(left.id);
    for (const [grip, by] of [
      [at.x, 60],
      [at.right - 1, 40],
    ] as const) {
      await page.reload();
      await expect(refusal).toHaveCount(0);
      const place = await still(theirs);
      await dragTo(page, { x: place.x + grip - at.x, y: place.y }, { x: place.x + grip - at.x + by, y: place.y });
      await expect(refusal).toBeVisible();
      await expect(question).toHaveCount(0);
      // The sentence pushes the plan down; along its time the bar is where it was.
      expect(await still(theirs)).toMatchObject({ x: place.x, right: place.right });
    }
    expect(await stored(left.id)).toEqual(untouched);

    // It can be shorter, and begin earlier; and right after that go to a room that is offered.
    const whole = await still(theirs);
    await dragTo(page, { x: whole.right - 1, y: whole.y }, { x: whole.right - 41, y: whole.y });
    await expect(asked.filter({ hasText: /^After: / })).toHaveCount(1);
    await expect(refusal).toHaveCount(0);
    const shorter = saves();
    await page.keyboard.press('Enter');
    expect(await shorter).toBe(200);
    expect((await stored(left.id)).end).toBeLessThan(untouched.end);
    const short = await still(theirs);
    await dragTo(page, short, { x: short.x - 60, y: short.y });
    await expect(asked.filter({ hasText: /^After: / })).toHaveCount(1);
    const earlier = saves();
    await page.keyboard.press('Enter');
    expect(await earlier).toBe(200);
    expect((await stored(left.id)).start).toBeLessThan(untouched.start);
    expect((await stored(left.id)).room).toBe(hall.id);
    const now = await still(theirs);
    const turing = await treeRows(page).filter({ hasText: ROOMS[1] }).boundingBox();
    if (!turing) throw new Error(`no row ${ROOMS[1]}`);
    await dragTo(page, now, { x: now.x, y: turing.y + turing.height / 2 });
    await expect(asked.filter({ hasText: /^After: Turing, / })).toHaveCount(1);
    const moved = saves();
    await page.keyboard.press('Enter');
    expect(await moved).toBe(200);
    expect((await stored(left.id)).room).toBe(rooms[1].id);
    // Nothing is booked in it any more: its row goes.
    await expect(treeRows(page).filter({ hasText: HALL })).toHaveCount(0);
  });
}

test('Rooms: “Book” refuses a day past a room’s last, and a room of an archived category has a row only while booked', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chromium', 'the same page in every browser');
  const t = textsOf('en');
  const alice = await signedIn(PEOPLE.alice);
  const { organization, rooms, siteId, library } = await shop(alice, `Last day ${tagOf('en', info)}`, 'en');
  const [last, after] = [addDays(todayHere(), 1), addDays(todayHere(), 2)];
  await library('PATCH', `/resources/${rooms[0].id}`, { active_until: last });
  const halls = await library<{ resource_type_id: string; booking_type_id: string }>('POST', `${PLUGIN}/categories`, {
    name: 'Halls',
    preset: 'room',
    language: 'en',
  });
  const inHalls = (name: string) =>
    library<{ id: string }>('POST', `${PLUGIN}/items`, {
      category_id: halls.resource_type_id,
      name,
      parent_id: siteId,
    });
  const [booked] = [await inHalls('Booked hall'), await inHalls('Empty hall')];
  await library('POST', '/bookings', {
    booking_type_id: halls.booking_type_id,
    start: `${after}T08:00:00Z`,
    end: `${after}T10:00:00Z`,
    resources: [{ resource_id: booked.id }],
  });
  await library('PATCH', `/booking-types/${halls.booking_type_id}`, { archived: true });

  await signIn(page, PEOPLE.alice, t);
  const rows = treeRows(page);
  const at = (day: string) =>
    page.goto(`/o/${organization}/equipment/calendar?show=timeline&view=day&room=${rooms[0].id}&date=${day}`);
  const press = (key: string) => page.getByRole('button', { name: t(key), exact: true }).click();
  await at(after);
  await expect(rows.filter({ hasText: 'Booked hall' })).toHaveText(`Booked hall${t('app.equipment.plan.archived')}`);
  await expect(rows.filter({ hasText: ROOMS[1] })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'Empty hall' })).toHaveCount(0);

  const refusal = page.getByRole('alert').filter({ hasText: `${ROOMS[0]} takes no bookings after ` });
  await press('app.equipment.rooms.book');
  await expect(refusal).toHaveCount(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Said again, it comes anew, for a screen reader too.
  const first = await refusal.elementHandle();
  await press('app.equipment.rooms.book');
  await expect.poll(() => first?.evaluate((element) => element.isConnected)).toBe(false);
  await expect(refusal).toHaveCount(1);
  await press('app.equipment.rooms.calendar');
  await expect(page.locator('os-calendar')).toBeVisible();
  await expect(refusal).toHaveCount(0);
  // On its last day it is booked as ever.
  await at(last);
  await press('app.equipment.rooms.book');
  await expect(page.getByRole('dialog', { name: `Book ${ROOMS[0]}`, exact: true })).toBeVisible();
  await expect(refusal).toHaveCount(0);
});

test('what a workspace’s page or Rooms couldn’t read is said until it can be read', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'the same page in every browser');
  const t = textsOf('en');
  const alice = await signedIn(PEOPLE.alice);
  const { organization, rooms, library } = await shop(alice, `Unread ${tagOf('en', info)}`, 'en');
  const studio = await library<{ id: string }>('POST', '/workspaces', { name: 'Studio', time_zone: ZONE });
  await library('POST', `/workspaces/${studio.id}/nodes`, { resource_id: rooms[0].id });
  await signIn(page, PEOPLE.alice, t);
  const reads = (url: URL) => url.pathname.endsWith('/timeline');
  for (const [path, element] of [
    [`w/${studio.id}?view=timeline&`, 'os-timeline'],
    [`w/${studio.id}?view=calendar&`, 'os-calendar'],
    ['equipment/calendar?show=timeline&', 'os-timeline'],
  ] as const) {
    await page.goto(`/o/${organization}/${path}date=${todayHere()}`);
    const view = page.locator(element);
    await expect(view.locator('.b-grid-row, .b-cal-cell-header, .b-dayview-day-container').first()).toBeVisible();
    const again = () => view.evaluate((shown) => (shown as HTMLElement & { reload(): Promise<void> }).reload());
    await again(); // so that no read of the page's start is still on its way
    await page.route(reads, (route) => route.abort());
    await again();
    const alert = page.getByRole('alert').filter({ hasText: /\S/ });
    await expect(alert).toHaveCount(1);
    await page.unroute(reads);
    await again();
    await expect(alert).toHaveCount(0);
  }
});

test('at a text of 200% the row holds the name and its note, and pointing at it says all of the note', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chromium', 'the browser’s text size, through its own protocol');
  const t = textsOf('en');
  const alice = await signedIn(PEOPLE.alice);
  const { organization, add, library } = await shop(alice, `Large text ${tagOf('en', info)}`, 'en');
  const day = addDays(todayHere(), 1);
  const hall = await add(HALL, 'room');
  await library('POST', '/bookings', {
    booking_type_id: hall.type,
    start: `${day}T08:00:00Z`,
    end: `${day}T10:00:00Z`,
    resources: [{ resource_id: hall.id }],
  });
  await library('PATCH', `/resources/${hall.id}`, { active_until: addDays(todayHere(), -1) });

  await signIn(page, PEOPLE.alice, t);
  const client = await page.context().newCDPSession(page);
  const row = treeRows(page).filter({ hasText: HALL });
  const note = row.locator('.os-resource-note');
  for (const size of [16, 32]) {
    await client.send('Page.setFontSizes', { fontSizes: { standard: size, fixed: size } });
    await page.goto(`/o/${organization}/equipment/all?date=${day}`);
    await expect(note).toHaveText(t('app.equipment.plan.retired'));
    await expect
      .poll(async () => {
        const [outer, name, under] = [
          await row.boundingBox(),
          await row.locator('.b-tree-cell-value').boundingBox(),
          await note.boundingBox(),
        ];
        if (!outer || !name || !under) return 'not drawn';
        const [top, bottom] = [name.y - outer.y, outer.y + outer.height - (under.y + under.height)];
        return top >= -0.5 && bottom >= -0.5 ? 'fits' : `${top} above, ${bottom} below`;
      })
      .toBe('fits');
  }
  await row.locator('.b-tree-cell').hover();
  await expect(page.locator('.os-resource-tip-note')).toHaveText(t('app.equipment.plan.retired'));
});
