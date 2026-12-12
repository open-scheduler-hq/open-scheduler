/** The timeline on the app's workspace page: its rows, its days, and drawing a booking on a row. */
import { expect, type Locator, type Page } from '@playwright/test';

export function treeRows(page: Page): Locator {
  return page.locator('os-timeline .b-grid-sub-grid-locked .b-grid-row');
}

/** A row's id: a resource's row has the resource's id. */
export async function rowId(page: Page, name: string): Promise<string> {
  const id = await treeRows(page)
    .filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) })
    .getAttribute('data-id');
  if (!id) throw new Error(`no row "${name}"`);
  return id;
}

/** The row's part on the time axis. */
export async function row(page: Page, name: string): Promise<Locator> {
  return page.locator(`os-timeline .b-grid-sub-grid-normal .b-grid-row[data-id="${await rowId(page, name)}"]`);
}

/**
 * Where the day of `date` (`YYYY-MM-DD`) is on screen in the week view: the day header cell whose text ends in its
 * day of the month ("Tu 15", "Di. 15."), whatever the locale's first day of the week.
 */
export async function dayCell(page: Page, date: string): Promise<{ x: number; width: number }> {
  const day = Number(date.slice(8, 10));
  const cells = page
    .locator('os-timeline .b-sch-header-time-axis-cell')
    .filter({ hasText: new RegExp(`(^|\\D)0?${day}\\.?\\s*$`) });
  await expect(cells.first()).toBeVisible();
  for (const cell of await cells.all()) {
    const found = await cell.boundingBox();
    if (found && found.width > 0 && found.width < 400 && found.x > 0) return { x: found.x, width: found.width };
  }
  throw new Error(`no day ${date} on screen`);
}

/**
 * Where drawing from the day `from` to the day `to` on `resource`'s row starts and ends, once the timeline stands still:
 * the same place three times in a row. Bookings that arrive after the rows move and grow them, and a press on a place
 * measured before that draws on another row, or nothing.
 */
async function drawnAt(page: Page, resource: string, from: string, to: string): Promise<[number, number, number]> {
  let last = '';
  let same = 0;
  let at: [number, number, number] = [0, 0, 0];
  await expect(async () => {
    const box = await (await row(page, resource)).boundingBox();
    if (!box) throw new Error(`no row ${resource} on screen`);
    const [start, end] = [await dayCell(page, from), await dayCell(page, to)];
    at = [start.x + start.width * 0.2, end.x + end.width * 0.8, box.y + box.height / 2];
    const now = at.map(Math.round).join();
    same = now === last ? same + 1 : 1;
    last = now;
    expect(same, 'the timeline still moves').toBeGreaterThanOrEqual(3);
  }).toPass({ intervals: [100], timeout: 10_000 });
  return at;
}

/** Draws a booking on `resource`'s row from the day `from` to the day `to` (`YYYY-MM-DD`, both included). */
export async function drawDays(page: Page, resource: string, from: string, to: string): Promise<void> {
  const [x1, x2, y] = await drawnAt(page, resource, from, to);
  await page.mouse.move(x1, y);
  await page.mouse.down();
  await page.mouse.move((x1 + x2) / 2, y, { steps: 8 });
  await page.mouse.move(x2, y, { steps: 8 });
  await page.mouse.up();
}

/** A booking's bar on the timeline. */
export function barOf(page: Page, bookingId: string): Locator {
  return page.locator(`os-timeline .b-sch-event-wrap[data-event-id="${bookingId}"] .b-sch-event`);
}
