/**
 * `<os-timeline>` where scrollbars take room beside what they scroll, as on Windows and Linux (Playwright hides
 * them otherwise): the days on screen don't depend on whether the rows need one just now (M5 spec §10).
 */
import { expect, test } from '@playwright/test';
import { onScreen, open, showsAllOf } from './helpers';

test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] }, viewport: { width: 1392, height: 330 } });

for (const host of ['a page', 'a page with thin scrollbars of its own']) {
  test(`on ${host}, a month that shows today stays where it is as the rows’ scrollbar comes and goes`, async ({
    page,
  }) => {
    if (host !== 'a page') {
      // They don't reach into the element, whose scrollbar stays as wide as the system's.
      await page.addInitScript(() =>
        document.addEventListener('DOMContentLoaded', () => {
          const style = document.createElement('style');
          style.textContent = '::-webkit-scrollbar { width: 8px; }';
          document.head.append(style);
        }),
      );
    }
    await page.clock.setFixedTime(new Date('2026-12-30T10:00:00Z'));
    await open(page, 'locale=en&view=month');
    await showsAllOf(page, '2026-12-30');
    const [first] = await onScreen(page);
    const width = () =>
      page.locator('os-timeline .b-grid-sub-grid-normal').evaluate((node) => (node as HTMLElement).clientWidth);
    const beside = await width();
    await page.locator('os-timeline [name="collapse-all"]').click();
    await expect.poll(width).toBe(beside + 15); // no scrollbar now
    await showsAllOf(page, '2026-12-30');
    expect((await onScreen(page))[0]).toBe(first);
    await page.locator('os-timeline [name="expand-all"]').click();
    await expect.poll(width).toBe(beside);
    await showsAllOf(page, '2026-12-30');
    expect((await onScreen(page))[0]).toBe(first);
  });
}

/**
 * A Mac shows scrollbars or hides them by what is plugged in, and Bryntum measures none in a tab opened in the
 * background. It then tells the schedulers it finds in the page, not one in a shadow root.
 */
for (const [name, before, after, view, host] of [
  ['shown', 'auto', 'auto', 'month', ''],
  ['hidden', 'none', 'none', 'month', ''],
  ['hidden at first, then shown', 'none', 'auto', 'month', ''],
  ['shown at first, then hidden', 'auto', 'none', 'month', ''],
  ['hidden, in a page that gives its own a look', 'none', 'none', 'month', 'scrollbar-color: red blue;'],
  ['hidden, in a year', 'none', 'none', 'year', ''],
] as const) {
  test(`with the system’s scrollbars ${name}, the days have one that can be dragged`, async ({ page }) => {
    await page.addInitScript(
      ([first, look]) => {
        document.addEventListener('DOMContentLoaded', () => {
          const style = document.createElement('style');
          style.id = 'system';
          style.textContent = `.b-scrollbar-measure-element { scrollbar-width: ${first}; }`;
          const own = document.createElement('style');
          own.textContent = `html { ${look} }`;
          document.head.append(style, own);
        });
      },
      [before, host] as const,
    );
    await page.setViewportSize({ width: 1392, height: 800 }); // with the bar in it
    await open(page, `locale=en&view=${view}&date=2026-12-01`);
    await expect(page.locator('os-timeline .b-sch-event').first()).toBeVisible();
    await page.waitForTimeout(500); // drawn, by what was measured first
    await page.evaluate((then) => {
      const style = document.querySelector('#system');
      if (style) style.textContent = `.b-scrollbar-measure-element { scrollbar-width: ${then}; }`;
    }, after);
    // Bryntum hears it from an observer, and leaves a hidden one in the pointer's reach for 1.5 s after a scroll.
    await page.waitForTimeout(2200);
    const bar = page.locator('os-timeline .b-virtual-scroller').last();
    const box = await bar.boundingBox();
    if (!box) throw new Error('no scrollbar');
    expect(box.height).toBeGreaterThanOrEqual(8);
    // A page's `scrollbar-color` or `scrollbar-width` would turn it back into the system's, which a Mac may hide.
    const look = await bar.evaluate((node) => {
      const { scrollbarColor, scrollbarWidth } = getComputedStyle(node);
      return [scrollbarColor, scrollbarWidth];
    });
    expect(look).toEqual(['auto', 'auto']);
    const [first] = await onScreen(page);
    const place = await bar.evaluate((node) => (node.scrollLeft + node.clientWidth / 2) / node.scrollWidth);
    await page.mouse.move(box.x + place * box.width, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + place * box.width + 60, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await onScreen(page))[0]).not.toBe(first);
  });
}
