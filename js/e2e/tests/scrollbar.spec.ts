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
