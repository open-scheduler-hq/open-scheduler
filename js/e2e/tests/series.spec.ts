/**
 * Series in the demo host (M2 spec §7, §10.6): the sample's microscopy training repeats every Thursday from 14:00 to
 * 16:00 on Microscope 1, skipping Christmas Eve and New Year's Eve, when the lab closes at noon. Its occurrences show a
 * repeat marker, and their tooltip says they're part of a series; one dragged on its own moves alone.
 */
import { expect, type Locator, test } from '@playwright/test';
import {
  bar,
  booking,
  box,
  center,
  DAY,
  drag,
  nextWrite,
  occurrences,
  open,
  series,
  THIS_WEEK,
  treeRows,
} from './helpers';

/** The week of the training's sixth session, Thursday 2027-01-14, and the week after it. */
const SIXTH_WEEK = 'locale=en&view=week&date=2027-01-11';
const SEVENTH_WEEK = 'locale=en&view=week&date=2027-01-18';

function eventOf(target: Locator): Locator {
  return target.locator('.b-sch-event');
}

function iso(text: string | null | undefined): string | null {
  return text ? new Date(text).toISOString() : null;
}

test('an occurrence shows a repeat marker, and its tooltip says it repeats', async ({ page }) => {
  await open(page, THIS_WEEK);
  const training = await series(page, 'Lab equipment', 'Microscopy training');
  const [first] = await occurrences(page, 'Lab equipment', training.id);
  expect(iso(first?.start)).toBe('2026-12-17T13:00:00.000Z'); // Thursday 14:00 in Berlin
  if (!first) throw new Error('no occurrence');
  const target = await bar(page, first, 'Microscope 1');
  await expect(target.locator('.os-repeat')).toHaveText('↻');
  await expect(target).toContainText('Booking'); // the type's name, after the marker
  await expect(eventOf(target)).toHaveClass(/os-occurrence/);
  await target.hover();
  const tooltip = page.locator('os-timeline .b-sch-event-tooltip');
  await expect(tooltip).toContainText('Part of a repeating series');
  await expect(tooltip).toContainText('Microscopy training');

  const imaging = await booking(page, 'Lab equipment', 'Cell imaging'); // a single booking: no marker
  const single = await bar(page, imaging, 'Microscope 1');
  await expect(single.locator('.os-repeat')).toHaveCount(0);
  await expect(eventOf(single)).not.toHaveClass(/os-occurrence/);

  await page.mouse.move(0, 0);
  await page.locator('#locale').selectOption('de');
  await expect(page.locator('#who')).toHaveText('Angemeldet als Alice');
  await expect(async () => {
    await page.mouse.move(0, 0);
    await target.hover();
    await expect(tooltip).toContainText('Teil einer Serie', { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
});

test('an occurrence dragged on its own moves alone, and stays in the series', async ({ page }) => {
  await open(page, SIXTH_WEEK);
  const training = await series(page, 'Lab equipment', 'Microscopy training');
  const before = await occurrences(page, 'Lab equipment', training.id);
  const sixth = before.find((item) => iso(item.start) === '2027-01-14T13:00:00.000Z');
  if (!sixth) throw new Error('no session on 2027-01-14');
  const target = await bar(page, sixth, 'Microscope 1');
  const thursday = await box(target);
  const from = await center(target);
  const written = nextWrite(page, 'PATCH');
  await drag(page, from, { x: from.x + DAY, y: from.y }); // to Friday, 14:00 to 16:00
  expect((await written).status()).toBe(200);
  await expect.poll(async () => Math.round((await center(target)).x - from.x)).toBe(DAY);
  await expect(target.locator('.os-repeat')).toHaveText('↻'); // still an occurrence
  await expect(eventOf(target)).toHaveClass(/os-occurrence/);

  const after = await occurrences(page, 'Lab equipment', training.id);
  const moved = after.find((item) => item.id === sixth.id);
  expect([iso(moved?.start), iso(moved?.end), moved?.series_id, iso(moved?.recurrence_id)]).toEqual([
    '2027-01-15T13:00:00.000Z',
    '2027-01-15T15:00:00.000Z',
    training.id,
    '2027-01-14T13:00:00.000Z', // its place in the pattern stays
  ]);
  const others = (list: typeof before) =>
    list.filter((item) => item.id !== sixth.id).map((item) => [item.id, item.start, item.end, item.version]);
  expect(others(after)).toEqual(others(before)); // the other sessions didn't move
  expect((await series(page, 'Lab equipment', 'Microscopy training')).version).toBe(training.version);

  await page.goto(`/?${SEVENTH_WEEK}`); // still signed in: the next session is on Thursday at 14:00, as before
  await expect(treeRows(page).first()).toBeVisible();
  const seventh = after.find((item) => iso(item.start) === '2027-01-21T13:00:00.000Z');
  if (!seventh) throw new Error('no session on 2027-01-21');
  const next = await bar(page, seventh, 'Microscope 1');
  await expect(next.locator('.os-repeat')).toHaveText('↻');
  expect(Math.round((await box(next)).x - thursday.x)).toBe(0);
});
