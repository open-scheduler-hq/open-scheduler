/**
 * With `open-resources` a row's name opens what it names: `<os-timeline>` tells the page with `os-open-resource`, by a
 * click, a tap or Enter, and opens nothing by itself. A group's name isn't one, and without the attribute none is.
 */
import { expect, type Page, test } from '@playwright/test';
import { box, open, resourceId, THIS_WEEK, treeRows } from './helpers';

async function listen(page: Page): Promise<void> {
  await page.evaluate(() => {
    const told: string[] = [];
    Object.assign(window, { told });
    document.addEventListener('os-open-resource', (event) =>
      told.push((event as CustomEvent<{ resource: string }>).detail.resource),
    );
  });
}

const told = (page: Page) => page.evaluate(() => (window as unknown as { told: string[] }).told);
const named = (page: Page, name: string) => page.locator('os-timeline .b-tree-cell').getByText(name, { exact: true });

test('a row’s name tells the page which resource to open; a group’s doesn’t', async ({ page }) => {
  await open(page, THIS_WEEK);
  await listen(page);
  const microscope = await resourceId(page, 'Microscope 1');
  await expect(page.locator('os-timeline .os-open-resource')).toHaveCount(0);
  await named(page, 'Microscope 1').click();

  await page.locator('os-timeline').evaluate((element) => element.setAttribute('open-resources', ''));
  await expect(page.locator('os-timeline .os-open-resource')).toHaveText(['Microscope 1', 'Microscope 2', 'Laptops']);
  await named(page, 'Lab A').click();
  expect(await told(page)).toEqual([]);

  await named(page, 'Microscope 1').click();
  await expect.poll(() => told(page)).toEqual([microscope]);
  await named(page, 'Microscope 1').hover();
  await expect(named(page, 'Microscope 1')).toHaveCSS('text-decoration-line', 'underline');
  await expect(named(page, 'Microscope 1')).toHaveCSS('cursor', 'pointer');

  // A long name ends in "…" at the column's edge, as one does that is only a text.
  const cut = await named(page, 'Laptops').evaluate((name) => {
    name.textContent = 'Laptops for the whole of the laboratory and its guests';
    const value = name.closest('.b-tree-cell-value') as HTMLElement;
    const edge = value.closest('.b-tree-cell')?.getBoundingClientRect().right ?? 0;
    const { overflowX, textOverflow } = getComputedStyle(value);
    const within = value.getBoundingClientRect().right <= edge;
    name.textContent = 'Laptops';
    return { overflowX, textOverflow, within };
  });
  expect(cut).toEqual({ overflowX: 'hidden', textOverflow: 'ellipsis', within: true });

  // The keyboard: from the name's cell down to the next row, and Enter.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => told(page)).toEqual([microscope, await resourceId(page, 'Microscope 2')]);

  // Beside the name, the row is only a row.
  const cell = await box(treeRows(page).filter({ hasText: 'Laptops' }));
  await page.mouse.click(cell.x + cell.width - 6, cell.y + cell.height / 2);
  expect(await told(page)).toHaveLength(2);
});
