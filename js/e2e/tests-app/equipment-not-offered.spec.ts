/**
 * An item that takes no new bookings (M10 spec §6.3): a room retired since it was booked has its row on All bookings and
 * on Rooms' timeline while something is booked in it. A time drawn there, and another room's booking dropped there, are
 * refused with a sentence before anything is asked; what is booked there moves within the row and to another room's. Its
 * note stays whole in a large text. In an organization of its own, open day and night, on the next day.
 */
import { addDays, PEOPLE, signedIn } from './api';
import { dragTo, drawHours, ROOMS, shop, still, todayHere } from './equipment-plan';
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
      const found = await library<{ start: string; version: number; resources: { resource_id: string }[] }>(
        'GET',
        `/bookings/${id}`,
      );
      return { version: found.version, room: found.resources[0]?.resource_id, start: Date.parse(found.start) };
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

    // Within its own row the one booked there still moves, and to a room that is offered.
    const at = await still(theirs);
    await dragTo(page, at, { x: at.x + 60, y: at.y });
    await expect(asked.filter({ hasText: /^After: / })).toHaveCount(1);
    await expect(refusal).toHaveCount(0);
    const later = saves();
    await page.keyboard.press('Enter');
    expect(await later).toBe(200);
    expect((await stored(left.id)).start).toBeGreaterThan(before.start);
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
  });
}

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
