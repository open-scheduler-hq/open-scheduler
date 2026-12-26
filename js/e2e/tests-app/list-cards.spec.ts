/**
 * The app's lists on a phone (js/app-web/src/ui/table.tsx): each row is a card that begins with what the row is
 * called, its short values share lines, what isn't there takes no room, and nothing the wide table shows is missing.
 * For a screen reader it stays the same table.
 */
import type { Locator, Page } from '@playwright/test';
import { type Api, PEOPLE, signedIn } from './api';
import { expect, test } from './fixtures';
import { germanOrganization } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
test.use({ locale: 'en-US' });

const LONG = 'Anna-Katharina Freifrau von Hohenstein';
const PHONES = [
  { width: 390, height: 844 },
  { width: 320, height: 640 },
];

interface Cell {
  text: string;
  label: string;
  /** Whether it takes part in the card: neither left out nor only read out. */
  seen: boolean;
  /** Whether its column's name stands over it. */
  named: boolean;
  top: number;
  left: number;
  right: number;
}

/** The rows of `table`, cell by cell, as they are drawn. */
const drawn = (table: Locator) =>
  table.locator('tbody [role="row"]').evaluateAll((rows) =>
    rows.map((row) => ({
      height: row.getBoundingClientRect().height,
      cells: [...row.children].map((cell): Cell => {
        const box = cell.getBoundingClientRect();
        const before = getComputedStyle(cell, '::before');
        return {
          text: (cell.textContent ?? '').trim(),
          label: cell.getAttribute('data-label') ?? '',
          seen: box.width > 1 && box.height > 1,
          named: before.display !== 'none' && before.content !== 'none',
          top: Math.round(box.top),
          left: box.left,
          right: box.right,
        };
      }),
    })),
  );

async function organization(alice: Api, name: string): Promise<string> {
  const org = await germanOrganization(alice, name, 'en', 'Europe/Berlin');
  await alice.app('POST', '/products/products.leave', { answers: {} }, org);
  await alice.app('POST', '/products/products.planning', { answers: {} }, org);
  for (const who of [LONG, 'Bernd Bauer'])
    await alice.library('POST', '/plugins/products/people', { name: who, fields: { joined: '2020-01-01' } }, org);
  return org;
}

/** Opens `path` on a desktop, then on each phone: what `table` shows there, against the wide table. */
async function compared(page: Page, path: string, name: string, most: number) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(path);
  const table = page.getByRole('table', { name });
  await expect(table.getByRole('row')).not.toHaveCount(0);
  const wide = await drawn(table);
  const [rows, cells] = [await table.getByRole('row').count(), await table.getByRole('cell').count()];
  for (const size of PHONES) {
    const at = `${name} at ${size.width}`;
    await page.setViewportSize(size);
    await page.goto(path);
    await expect(table.getByRole('row'), at).toHaveCount(rows);
    const cards = await drawn(table);
    expect(cards.length, at).toBe(wide.length);
    for (const [index, card] of cards.entries()) {
      const title = card.cells[0];
      expect([title?.seen, title?.named], at).toEqual([true, false]);
      expect(Math.min(...card.cells.filter((cell) => cell.seen).map((cell) => cell.top)), at).toBe(title?.top);
      // What the wide table says is there, under its column's name; a dash or nothing takes no room.
      for (const [column, cell] of card.cells.entries()) {
        const told = wide[index]?.cells[column]?.text ?? '';
        expect(cell.text, at).toBe(told);
        expect([cell.label, cell.seen], at).toEqual([cell.label, told !== '' && told !== '–']);
        expect(cell.left >= 0 && cell.right <= size.width, `${at}: ${cell.label}`).toBe(true);
      }
      expect(card.height, at).toBeLessThanOrEqual(most);
    }
    const lines = new Set(cards[0]?.cells.filter((cell) => cell.seen).map((cell) => cell.top));
    expect(lines.size, at).toBeLessThan(cards[0]?.cells.filter((cell) => cell.seen).length ?? 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), at).toBeLessThanOrEqual(size.width);
    // The same table to a screen reader, what isn't there included: each cell keeps its place under its column.
    expect([await table.getByRole('row').count(), await table.getByRole('cell').count()], at).toEqual([rows, cells]);
    expect(await table.getByRole('columnheader').count(), at).toBe(cards[0]?.cells.length);
  }
}

test('a list’s cards on a phone are short, and miss nothing the table shows', async ({ page }, info) => {
  const alice = await signedIn(PEOPLE.alice);
  const org = await organization(alice, `Cards ${info.project.name}${info.retry}`);
  await signIn(page, PEOPLE.alice, t);
  await compared(page, `/o/${org}/leave/reports`, t('app.leave.reports.caption'), 230);
  await compared(page, `/o/${org}/planning/reports`, 'Utilization per person', 150);
  await compared(page, `/o/${org}/admin/members`, t('app.admin.members'), 200);
  // The buttons of a card are all there, large enough for a thumb.
  for (const button of await page.getByRole('table').getByRole('button').all()) {
    const box = await button.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(36);
    expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(320);
  }
  // In People a long name stands beside the person's picture, not under it.
  await page.goto(`/o/${org}/people`);
  const long = page.getByRole('link', { name: LONG });
  const name = await long.boundingBox();
  const picture = await page.getByRole('cell').filter({ has: long }).locator('.MuiAvatar-root').boundingBox();
  expect(name?.height ?? 0, 'the name takes two lines').toBeGreaterThan(36);
  expect(name?.x ?? 0).toBeGreaterThan((picture?.x ?? 999) + (picture?.width ?? 0));
  await alice.request.dispose();
});
