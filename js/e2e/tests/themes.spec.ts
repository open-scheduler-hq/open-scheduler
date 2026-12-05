/**
 * Themes (M5 spec §16.3): `theme="dark"` turns every element dark, `auto` follows the system, a change at runtime
 * repaints only its element, and our own colors (privacy, pending, utilization) have dark values too.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { open, openForm, openPage, THIS_WEEK } from './helpers';

/** Relative luminance (0 black … 1 white) of what `locator` shows: its text, and the first background behind it. */
function shades(locator: Locator): Promise<{ background: number; text: number }> {
  return locator.evaluate((element) => {
    const luminance = (value: string) => {
      const [r = 0, g = 0, b = 0] = (value.match(/[\d.]+/g) ?? []).map(Number);
      const linear = (c: number) => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    };
    const opaque = (value: string) => value !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(value);
    let node: Element | null = element;
    let background = 'rgb(255, 255, 255)'; // the page's
    while (node) {
      const color = getComputedStyle(node).backgroundColor;
      if (opaque(color)) {
        background = color;
        break;
      }
      node = node.parentElement ?? ((node.getRootNode() as ShadowRoot).host as Element | undefined) ?? null;
    }
    return { background: luminance(background), text: luminance(getComputedStyle(element).color) };
  });
}

async function expectDark(locator: Locator, what: string): Promise<void> {
  await expect
    .poll(async () => {
      const { background, text } = await shades(locator);
      return background < 0.2 && text > 0.45;
    }, `${what} is dark, with light text`)
    .toBe(true);
}

async function expectLight(locator: Locator, what: string): Promise<void> {
  await expect
    .poll(async () => {
      const { background, text } = await shades(locator);
      return background > 0.7 && text < 0.3;
    }, `${what} is light, with dark text`)
    .toBe(true);
}

async function setTheme(page: Page, element: string, theme: string): Promise<void> {
  await page
    .locator(element)
    .first()
    .evaluate((node, value) => node.setAttribute('theme', value), theme);
}

const NAME_CELL = 'os-timeline .b-grid-sub-grid-locked .b-grid-row .b-grid-cell';

test('done-when 16: theme="dark" turns the timeline, its toolbar, filter panel and sheet dark', async ({ page }) => {
  await open(page, THIS_WEEK);
  await expectLight(page.locator(NAME_CELL).first(), 'the light name column');
  await setTheme(page, 'os-timeline', 'dark');
  await expectDark(page.locator(NAME_CELL).first(), 'the name column');
  await expectDark(page.locator('os-timeline .b-sch-header-time-axis-cell').first(), 'the time axis');
  await expectDark(page.locator('os-timeline .os-toolbar'), 'the toolbar');
  await page.locator('os-timeline [name="filter"]').click();
  await expectDark(page.locator('os-timeline .os-filter-panel legend').first(), 'the filter panel');
  await page.keyboard.press('Escape');
  const form = await openForm(page, page.locator('os-timeline .b-sch-event').first());
  await expectDark(form.locator('h2'), 'the sheet’s form');
  await expect(form).toHaveAttribute('theme', 'dark');
});

test('done-when 16: theme="dark" turns the list, the calendar and the form dark', async ({ page }) => {
  await openPage(page, '/demo/list', 'locale=en', 'Bob', 'os-list');
  await setTheme(page, 'os-list', 'dark');
  await expectDark(page.locator('os-list .b-grid-row .b-grid-cell').first(), 'the list');

  await page.goto('/demo/calendar?locale=en&view=week&date=2027-04-21');
  await expect(page.locator('os-calendar .b-day-view-day-detail').first()).toBeVisible();
  await setTheme(page, 'os-calendar', 'dark');
  await expectDark(page.locator('os-calendar .b-day-view-day-detail').first(), 'the calendar’s day');
  await expectDark(page.locator('os-calendar .b-cal-cell-header, os-calendar .b-day-name-date').first(), 'its header');

  await page.goto('/demo/form?locale=en');
  await page.locator('#new').click();
  const form = page.locator('os-booking-form');
  await expect(form.locator('h2')).toHaveText('New booking');
  await setTheme(page, 'os-booking-form', 'dark');
  await expectDark(form.locator('h2'), 'the form');
  await expectDark(form.locator('[name="description"]'), 'its text field');
});

test('done-when 16: theme="auto" follows the system, both ways', async ({ page }) => {
  await open(page, THIS_WEEK);
  await setTheme(page, 'os-timeline', 'auto');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectDark(page.locator(NAME_CELL).first(), 'auto under a dark system');
  await expectDark(page.locator('os-timeline .os-toolbar'), 'its toolbar');
  await page.emulateMedia({ colorScheme: 'light' });
  await expectLight(page.locator(NAME_CELL).first(), 'auto under a light system');
  await expectLight(page.locator('os-timeline .os-toolbar'), 'its toolbar');
});

test('a theme change repaints its own element only: a second timeline on the page stays light', async ({ page }) => {
  await open(page, THIS_WEEK);
  await page.locator('os-timeline').evaluate((first) => {
    const second = document.createElement('os-timeline');
    for (const name of ['api-base', 'workspace', 'locale', 'view', 'date']) {
      const value = first.getAttribute(name);
      if (value !== null) second.setAttribute(name, value);
    }
    second.id = 'second';
    second.style.cssText = 'display: block; height: 300px';
    first.after(second);
  });
  const second = page.locator('#second .b-grid-sub-grid-locked .b-grid-row .b-grid-cell').first();
  await expect(second).toBeVisible();
  await setTheme(page, 'os-timeline', 'dark');
  await expectDark(page.locator(NAME_CELL).first(), 'the first timeline');
  await expectLight(second, 'the second timeline');
  await setTheme(page, 'os-timeline', 'light');
  await expectLight(page.locator(NAME_CELL).first(), 'the first timeline again');
});

/** The background of a probe with `classes`, put in `element`'s shadow root: what our rules paint it. */
function paint(page: Page, element: string, html: string): Promise<string> {
  return page
    .locator(element)
    .first()
    .evaluate((host, markup) => {
      const root = host.shadowRoot as ShadowRoot;
      const holder = document.createElement('div');
      holder.innerHTML = markup;
      root.append(holder);
      const probe = holder.querySelector('[data-probe]') as HTMLElement;
      const style = getComputedStyle(probe);
      const painted = `${style.backgroundColor} ${style.backgroundImage} ${style.color}`;
      holder.remove();
      return painted;
    }, html);
}

test('done-when 16: privacy, busy and pending blocks and the utilization strip have dark colors of their own', async ({
  page,
}) => {
  await open(page, THIS_WEEK);
  const probes = {
    private: '<div class="b-sch-event os-private" data-probe>Absent</div>',
    busy: '<div class="b-sch-event os-busy" data-probe>Busy</div>',
    pending: '<div class="b-sch-event os-pending" data-probe>Pending</div>',
    calm: '<div class="os-u os-u-calm" data-probe>60%</div>',
    full: '<div class="os-u os-u-full" data-probe>100%</div>',
    away: '<div class="os-u os-u-away" data-probe></div>',
    offline: '<div class="os-offline" data-probe>Offline</div>',
  };
  const light: Record<string, string> = {};
  for (const [name, html] of Object.entries(probes)) light[name] = await paint(page, 'os-timeline', html);
  await setTheme(page, 'os-timeline', 'dark');
  await expect.poll(() => shades(page.locator(NAME_CELL).first()).then((s) => s.background < 0.2)).toBe(true);
  for (const [name, html] of Object.entries(probes)) {
    expect(await paint(page, 'os-timeline', html), name).not.toBe(light[name]);
  }
});

test('done-when 16: the calendar’s private and busy entries have dark colors of their own', async ({ page }) => {
  await openPage(page, '/demo/calendar', 'locale=en&view=week&date=2027-04-21', 'Bob', 'os-calendar');
  const probes = {
    private: '<div class="b-cal-event-wrap os-private"><div class="b-cal-event" data-probe>Absent</div></div>',
    busy: '<div class="b-cal-event-wrap os-busy"><div class="b-cal-event" data-probe>Busy</div></div>',
  };
  const light: Record<string, string> = {};
  for (const [name, html] of Object.entries(probes)) light[name] = await paint(page, 'os-calendar', html);
  await setTheme(page, 'os-calendar', 'dark');
  await expectDark(page.locator('os-calendar .b-day-view-day-detail').first(), 'the calendar');
  for (const [name, html] of Object.entries(probes)) {
    expect(await paint(page, 'os-calendar', html), name).not.toBe(light[name]);
  }
});
