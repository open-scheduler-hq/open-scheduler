/**
 * Narrow elements (M5 spec §16.1): under 600 px of their own width the timeline's toolbar is one row, Today, Back and
 * Forward with the period, and "⋯" for the rest; it drops the
 * year from its picker, narrows its name column and keeps bars finger-high; a view's sheet covers the view; the
 * calendar starts in the agenda; the list shows four columns; the form is one column. The element's width decides,
 * not the window's.
 */
import { expect, type Page, test } from '@playwright/test';
import { box, open, openForm, openPage, sheet, THIS_WEEK } from './helpers';

const PHONE = { width: 390, height: 844 };

function control(page: Page, name: string) {
  return page.locator(`os-timeline [name="${name}"]`);
}

function more(page: Page) {
  return page.locator('os-timeline .os-toolbar-more');
}

/** The timeline's frame while it is narrow. A wide one has a ⋯ as well when its controls don't fit in one row. */
function narrow(page: Page) {
  return page.locator('os-timeline .os-narrow');
}

/**
 * A phone shows about two days of a week, and Bryntum draws only the bars in view: this scrolls the first booking the
 * time axis holds into view and gives its bar. The view goes to its own day a moment after its rows are drawn, and takes
 * a bar scrolled to before that away again: so the bar must stay. Bryntum hides removed bars for reuse (`b-released`).
 */
async function firstBar(page: Page) {
  const bar = page.locator('os-timeline .b-sch-event-wrap:not(.b-released) .b-sch-event').first();
  await expect(async () => {
    await page.evaluate(async () => {
      const scheduler = (
        globalThis as unknown as { bryntum: { query(test: (widget: unknown) => boolean): unknown } }
      ).bryntum.query((widget) => (widget as { isScheduler?: boolean }).isScheduler === true) as {
        startDate: Date;
        endDate: Date;
        eventStore: { records: { startDate: Date; endDate: Date }[] };
        scrollEventIntoView(record: unknown, options: object): Promise<void>;
      };
      const shown = scheduler.eventStore.records.find(
        (record) => record.endDate > scheduler.startDate && record.startDate < scheduler.endDate,
      );
      if (shown) await scheduler.scrollEventIntoView(shown, { animate: false, block: 'center' });
    });
    await page.waitForTimeout(150);
    await expect(bar).toBeVisible({ timeout: 100 });
  }).toPass({ timeout: 15_000 });
  return bar;
}

async function viewChoices(page: Page): Promise<string[]> {
  return control(page, 'view')
    .locator('option')
    .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
}

const two = (value: number) => String(value).padStart(2, '0');
/** Every day of a year as the form writes it in English. */
const DATES = Array.from({ length: 365 }, (_, at) => {
  const day = new Date(Date.UTC(2026, 0, 1 + at));
  return `${two(day.getUTCMonth() + 1)}/${two(day.getUTCDate())}/2026`;
});

test.describe('a phone-sized page', () => {
  test.use({ viewport: PHONE });

  for (const [half, at] of [
    ['AM', '2026-12-26T09:12:00+01:00'],
    ['PM', '2026-12-26T21:12:00+01:00'],
  ] as const) {
    test(`in 16 px text, which Safari on an iPhone doesn’t zoom into, the form’s date and time show whole (${half})`, async ({
      page,
    }) => {
      await page.clock.install({ time: new Date(at) }); // the form opens at this time
      await open(page, THIS_WEEK);
      await page.goto('/demo/form?locale=en');
      await page.locator('#new').click();
      const form = page.locator('os-booking-form');
      await expect(form.locator('.osf-clock').first()).toBeVisible();
      const [date, clock] = [
        form.locator('.osf-date .b-field-inner').first(),
        form.locator('.osf-clock .b-field-inner').first(),
      ];
      // As wide as a dialog leaves the form on a phone of 390 px, where the two share a row, and on one of 320 px.
      for (const [width, rows] of [
        [342, 1],
        [272, 2],
      ] as const) {
        await form.evaluate(
          (element, px) => Object.assign(element.style, { fontSize: '16px', width: `${px}px` }),
          width,
        );
        for (const field of [date, clock]) {
          const [outer, last] = [await box(field), await box(field.locator('.b-field-trigger:visible').last())];
          expect(last.x + last.width, `${width}`).toBeLessThanOrEqual(outer.x + outer.width);
        }
        // Whatever the day: some are wider than others. Both widths are whole pixels, rounded.
        const cut = await date
          .locator('input')
          .first()
          .evaluate((element, texts) => {
            const input = element as HTMLInputElement;
            const was = input.value;
            const over = texts.map((text) => {
              input.value = text;
              return input.scrollWidth - input.clientWidth;
            });
            input.value = was;
            return Math.max(...over);
          }, DATES);
        expect(cut, `${width}`).toBeLessThanOrEqual(1);
        // The time is Bryntum's own element: a box for the hour, one for the minutes, and AM or PM.
        const time = clock.locator('bry-time');
        await expect(time.locator('button').last()).toHaveText(half);
        const { parts, spare } = await time.evaluate((element) => {
          const { paddingInlineStart, paddingInlineEnd } = getComputedStyle(element);
          const parts = [...(element.shadowRoot ?? element).children]
            .filter((part) => part.tagName !== 'STYLE')
            .map((part) => {
              const { marginInlineStart, marginInlineEnd } = getComputedStyle(part);
              return part.getBoundingClientRect().width + parseFloat(marginInlineStart) + parseFloat(marginInlineEnd);
            });
          const room = element.clientWidth - parseFloat(paddingInlineStart) - parseFloat(paddingInlineEnd);
          return { parts: parts.length, spare: room - parts.reduce((sum, part) => sum + part, 0) };
        });
        expect(parts, 'the hour, a colon, the minutes, and AM or PM').toBe(4);
        expect(spare, `${width}: room for a phone whose letters are wider`).toBeGreaterThanOrEqual(8);
        const [first, second] = [await box(date), await box(clock)];
        expect(second.y < first.y + first.height, `${width}`).toBe(rows === 1);
      }
    });
  }

  test('done-when 17: the timeline’s toolbar is one row, with Today, Back and Forward, the period and a ⋯ menu for the rest', async ({
    page,
  }) => {
    await open(page, THIS_WEEK);
    await expect(more(page)).toBeVisible();
    await expect(more(page)).toHaveAttribute('aria-label', 'More');
    const rest = ['view', 'group-by', 'filter', 'utilization'];
    for (const name of rest) await expect(control(page, name), name).toBeHidden();
    // One row, down to the narrowest phone: the buttons side by side, and the period between them and the ⋯.
    const period = page.locator('os-timeline .os-period');
    for (const width of [390, 360, 320]) {
      await page.setViewportSize({ ...PHONE, width });
      const parts = [control(page, 'today'), control(page, 'back'), control(page, 'forward'), period, more(page)];
      const boxes = await Promise.all(parts.map((part) => box(part)));
      for (const [index, one] of boxes.entries()) {
        const before = boxes[index - 1];
        if (before) expect(one.x, `${index} at ${width}`).toBeGreaterThanOrEqual(before.x + before.width);
      }
      const toolbar = await box(page.locator('os-timeline .os-toolbar'));
      expect(toolbar.height, `${width}`).toBeLessThanOrEqual(52);
      const last = boxes.at(-1);
      expect((last?.x ?? 0) + (last?.width ?? 0), `${width}`).toBeLessThanOrEqual(toolbar.x + toolbar.width);
    }
    // A day's date takes more lines there; the buttons stay as high as each other.
    await more(page).click();
    await control(page, 'view').selectOption('day');
    await expect.poll(async () => (await box(period)).height).toBeGreaterThan(30);
    expect((await box(more(page))).height).toBe((await box(control(page, 'today'))).height);
    await more(page).click();
    await control(page, 'view').selectOption('week');
    await page.setViewportSize(PHONE);
    // They work without the menu.
    const shown = (await period.textContent()) ?? '';
    await control(page, 'forward').click();
    await expect(period).not.toHaveText(shown);
    await control(page, 'back').click();
    await expect(period).toHaveText(shown);

    await more(page).click();
    await expect(more(page)).toHaveAttribute('aria-expanded', 'true');
    for (const name of rest) await expect(control(page, name), name).toBeVisible();
    expect(await viewChoices(page)).toEqual(['day', 'week', 'month']);
    await expect(page.locator('os-timeline .os-toolbar-actions button').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(more(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(control(page, 'view')).toBeHidden();

    // A choice runs and closes the menu.
    await more(page).click();
    await control(page, 'view').selectOption('day');
    await expect(more(page)).toHaveAttribute('aria-expanded', 'false');
    await more(page).click();
    await control(page, 'view').selectOption('week');

    // Filter opens its panel inside the menu, which stays open.
    await more(page).click();
    await control(page, 'filter').click();
    await expect(page.locator('os-timeline .os-filter-panel')).toBeVisible();
    await expect(more(page)).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
  });

  test('in a text twice as large the period keeps clear of the ⋯ button, in as many rows for each month', async ({
    page,
  }) => {
    test.setTimeout(60_000); // seventy-two periods
    await open(page, THIS_WEEK);
    const period = page.locator('os-timeline .os-period');
    const toolbar = page.locator('os-timeline .os-toolbar');
    /** The period's words, where they stand: past their box's end they'd run under the button. */
    const words = () =>
      period.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const { left, right, top, bottom } = range.getBoundingClientRect();
        return { left, right, top, bottom, lines: range.getClientRects().length };
      });
    const usual = (await box(toolbar)).height;
    await page.addStyleTag({ content: 'os-timeline { font-size: 28px; }' });
    await expect.poll(async () => (await box(toolbar)).height).toBeGreaterThan(usual);
    // Letters are wider on some systems than on others: in Verdana's, as wide as any there, most months take two lines.
    for (const [font, width] of ['system-ui', 'Verdana, "DejaVu Sans"'].flatMap((font) =>
      [390, 360, 320].map((width) => [font, width] as const),
    )) {
      await page.locator('os-timeline').evaluate((element, to) => {
        element.style.fontFamily = to;
      }, font);
      await page.setViewportSize({ ...PHONE, width });
      const heights = new Set<number>();
      for (const view of ['month', 'day', 'week']) {
        await more(page).click();
        await control(page, 'view').selectOption(view);
        for (let step = 0; step < 4; step += 1) {
          const shown = await period.textContent();
          const about = `${shown} at ${width}, ${font}`;
          const [text, bar, button] = [await words(), await box(toolbar), await box(more(page))];
          const beside = text.top < button.y + button.height && text.bottom > button.y;
          expect(text.right, about).toBeLessThanOrEqual(beside ? button.x : bar.x + bar.width);
          expect(button.x + button.width, about).toBeLessThanOrEqual(bar.x + bar.width);
          expect(button.height, about).toBe((await box(control(page, 'today'))).height);
          for (const name of ['today', 'back', 'forward']) {
            const other = await box(control(page, name));
            const over = text.left < other.x + other.width && text.top < other.y + other.height;
            expect(over, `${name}, ${about}`).toBe(false);
          }
          if (view === 'month') {
            expect(text.lines, about).toBeLessThanOrEqual(2);
            heights.add(bar.height);
          }
          await control(page, 'forward').click();
          await expect(period).not.toHaveText(shown ?? '');
        }
      }
      expect([...heights], `${width}, ${font}`).toHaveLength(1);
    }
    await page.locator('os-timeline').evaluate((element) => {
      element.style.fontFamily = '';
    });
    // Back at the usual size, one row again.
    await page.addStyleTag({ content: 'os-timeline { font-size: 14px; }' });
    await expect.poll(async () => (await box(toolbar)).height).toBeLessThanOrEqual(52);
  });

  test('the toolbar is as high for every month, whatever the text’s size, and one row where they all fit', async ({
    page,
  }) => {
    await open(page, THIS_WEEK);
    await more(page).click();
    await control(page, 'view').selectOption('month');
    const period = page.locator('os-timeline .os-period');
    const heights: Record<string, number[]> = {};
    for (let month = 0; month < 12; month += 1) {
      const shown = (await period.textContent()) ?? '';
      expect(shown).toMatch(/^[A-Z][a-z]+ \d{4}$/);
      const now = await page.locator('os-timeline').evaluate((element) => {
        const bar = element.shadowRoot?.querySelector('.os-toolbar') as HTMLElement;
        const { style } = element as HTMLElement;
        const before = style.cssText;
        const found: [string, number][] = [];
        for (const font of ['system-ui', 'Verdana, "DejaVu Sans"']) {
          for (const width of [320, 360, 390]) {
            for (const text of [14, 15.5, 17.5, 19, 20, 24]) {
              style.cssText = `${before}; font: ${text}px ${font}; width: ${width}px`;
              found.push([`${text} at ${width}, ${font}`, bar.offsetHeight]);
            }
          }
        }
        style.cssText = before;
        return found;
      });
      for (const [at, height] of now) heights[at] = [...(heights[at] ?? []), height];
      await control(page, 'forward').click();
      await expect(period).not.toHaveText(shown);
    }
    for (const [at, all] of Object.entries(heights)) expect(new Set(all).size, `${at}: ${all}`).toBe(1);
    const [usual] = heights['14 at 390, system-ui'] ?? [];
    expect(heights['15.5 at 390, system-ui']?.[0]).toBe(usual);
  });

  test('done-when 17: the name column is 120 px, and bars are at least 32 px high', async ({ page }) => {
    await open(page, THIS_WEEK);
    await expect
      .poll(async () => Math.round((await box(page.locator('os-timeline .b-grid-sub-grid-locked').first())).width))
      .toBe(120);
    const bar = await box(await firstBar(page));
    expect(bar.height).toBeGreaterThanOrEqual(32);
  });

  test('a long name breaks at a sensible place, and its text stays the name', async ({ page }) => {
    const names = ['Administration', 'Personalabteilung', 'Engineering Operations'];
    await page.route(/\/timeline\?/, async (route) => {
      const response = await route.fetch();
      const answer = (await response.json()) as { resources: { name: string }[] };
      for (const [index, name] of names.entries()) {
        const resource = answer.resources[index];
        if (resource) resource.name = name;
      }
      await route.fulfill({ response, json: answer });
    });
    await open(page, THIS_WEEK);
    for (const name of names) {
      const cell = page
        .locator('os-timeline .b-tree-cell-value')
        .filter({ hasText: new RegExp(`^${name}$`) })
        .first();
      await expect(cell).toBeVisible();
      const lines = await cell.evaluate((element) => {
        const range = document.createRange();
        const found: string[] = [];
        let top = Number.NaN;
        const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let text = walk.nextNode() as Text | null; text; text = walk.nextNode() as Text | null) {
          for (let at = 0; at < text.length; at += 1) {
            range.setStart(text, at);
            range.setEnd(text, at + 1);
            const box = range.getBoundingClientRect();
            if (box.width === 0) continue;
            if (!(Math.abs(box.top - top) < 4)) found.push('');
            top = box.top;
            found.push((found.pop() ?? '') + text.data[at]);
          }
        }
        return found.map((line) => line.trim());
      });
      expect(lines.length, name).toBe(2); // each is wider than the column
      // Never a letter or two alone, and only where a syllable ends.
      expect(lines.join('|'), name).toMatch(
        /^(Adminis\|tration|Administra\|tion|Personal\|abteilung|Personalab\|teilung|Engineering\|Operations)$/,
      );
    }
  });

  test('markup in a long name is text, not markup', async ({ page }) => {
    const name = 'Administration<u>Personalabteilung</u>';
    await page.route(/\/timeline\?/, async (route) => {
      const response = await route.fetch();
      const answer = (await response.json()) as { resources: { name: string }[] };
      if (answer.resources[0]) answer.resources[0].name = name;
      await route.fulfill({ response, json: answer });
    });
    await open(page, THIS_WEEK);
    const cell = page.locator('os-timeline .b-tree-cell-value').filter({ hasText: 'Personalabteilung' }).first();
    await expect(cell).toHaveText(name);
    await expect(cell.locator('.os-break').first()).toBeAttached(); // it did go in as parts
    await expect(cell.locator('u')).toHaveCount(0);
  });

  test('done-when 17: a double click on a bar opens the sheet over the element, about the screen', async ({ page }) => {
    await open(page, THIS_WEEK);
    await openForm(page, await firstBar(page));
    const element = await box(page.locator('os-timeline'));
    const shown = await box(sheet(page));
    const left = Math.max(0, element.x);
    const top = Math.max(0, element.y);
    const right = Math.min(PHONE.width, element.x + element.width);
    const bottom = Math.min(PHONE.height, element.y + element.height);
    expect(Math.abs(shown.x - left)).toBeLessThanOrEqual(1);
    expect(Math.abs(shown.y - top)).toBeLessThanOrEqual(1);
    expect(Math.abs(shown.width - (right - left))).toBeLessThanOrEqual(1);
    expect(Math.abs(shown.height - (bottom - top))).toBeLessThanOrEqual(1);
    expect(shown.width).toBeGreaterThan(PHONE.width * 0.9);
  });

  test('the sheet follows the element when the phone turns while it is open', async ({ page }) => {
    await open(page, THIS_WEEK);
    await openForm(page, await firstBar(page));
    const turned = { width: PHONE.height, height: PHONE.width };
    await page.setViewportSize(turned);
    await expect
      .poll(async () => {
        const element = await box(page.locator('os-timeline'));
        const shown = await box(sheet(page));
        const left = Math.max(0, element.x);
        const top = Math.max(0, element.y);
        const right = Math.min(turned.width, element.x + element.width);
        const bottom = Math.min(turned.height, element.y + element.height);
        return [shown.x - left, shown.y - top, shown.width - (right - left), shown.height - (bottom - top)].every(
          (gap) => Math.abs(gap) <= 1,
        );
      })
      .toBe(true);
    expect((await box(sheet(page))).width).toBeGreaterThan(PHONE.width);
  });

  test('done-when 17: the calendar page opens in the agenda', async ({ page }) => {
    await openPage(page, '/demo/calendar', 'locale=en', 'Bob', 'os-calendar');
    await expect(page.locator('os-calendar .b-agenda-view')).toBeVisible();
    await expect(page.locator('os-calendar [name="view"]')).toHaveValue('agenda');
  });

  test('done-when 17: the list shows Status, Type, Start and Resources, and keeps the rest for the column picker', async ({
    page,
  }) => {
    await openPage(page, '/demo/list', 'locale=en', 'Bob', 'os-list');
    await expect(page.locator('os-list .b-grid-header-text-content:visible')).toHaveText([
      'Status',
      'Type',
      'Resources',
      'Start',
    ]);
    const columns = await page.evaluate(() => {
      const bryntum = (globalThis as unknown as { bryntum: { query(test: (widget: unknown) => boolean): unknown } })
        .bryntum;
      const grid = bryntum.query((widget) => (widget as { isGrid?: boolean }).isGrid === true) as {
        columns: { records: { id: string; hidden: boolean }[] };
      };
      return grid.columns.records.filter((column) => column.hidden).map((column) => column.id);
    });
    expect(columns).toEqual(expect.arrayContaining(['end', 'bookedFor', 'createdBy', 'description']));
  });

  test('done-when 17: the form page lays out in one column', async ({ page }) => {
    await open(page, THIS_WEEK);
    await page.goto('/demo/form?locale=en');
    await page.locator('#new').click();
    const form = page.locator('os-booking-form');
    await expect(form.locator('h2')).toHaveText('New booking');
    await expect(form.locator('form.osf')).toHaveClass(/os-narrow/);
    const caption = await box(form.locator('.osf-time[data-edge="start"] > span').first());
    const date = await box(form.locator('.osf-time[data-edge="start"] .osf-date').first());
    expect(caption.y + caption.height).toBeLessThanOrEqual(date.y + 1);
    expect(await form.locator('form.osf').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  });

  test('an amount stands under its resource’s name, not over it', async ({ page }) => {
    await open(page, THIS_WEEK);
    await page.goto('/demo/form?locale=en');
    await page.locator('#workspace').selectOption({ label: 'Projects' });
    await page.locator('#new').click();
    const form = page.locator('os-booking-form');
    await expect(form.locator('h2')).toBeVisible();
    await form.getByRole('checkbox', { name: 'Bob', exact: true }).check();
    const row = form.locator('.osf-amount');
    const name = await box(row.locator('> span').first());
    const amount = await box(row.locator('input[name="amount"]'));
    const full = await box(row.locator('label'));
    expect(name.y + name.height).toBeLessThanOrEqual(amount.y + 1);
    expect(full.x).toBeGreaterThan(amount.x + amount.width);
    expect(await form.locator('form.osf').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  });
});

test('done-when 17: a timeline in a 500 px column of a wide page is narrow, and crossing either way closes the ⋯ menu', async ({
  page,
}) => {
  await open(page, THIS_WEEK);
  const timeline = page.locator('os-timeline');
  await expect(more(page)).toBeHidden();
  await timeline.evaluate((element) => {
    element.style.flex = 'none';
    element.style.width = '500px';
  });
  await expect(more(page)).toBeVisible();
  await more(page).click();
  await expect(control(page, 'view')).toBeVisible();
  await timeline.evaluate((element) => {
    element.style.width = '900px';
  });
  await expect(narrow(page)).toHaveCount(0);
  await expect(more(page)).toHaveAttribute('aria-expanded', 'false'); // it has what one row has no room for
  await expect(control(page, 'today')).toBeVisible();
  expect(await viewChoices(page)).toEqual(['day', 'week', 'month', 'year']);
  await timeline.evaluate((element) => {
    element.style.width = '500px';
  });
  await expect(more(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(control(page, 'view')).toBeHidden();
});

test('the focus on ⋯ goes to a control that was in its menu as the timeline widens, and back to ⋯ as it narrows', async ({
  page,
}) => {
  await open(page, THIS_WEEK);
  const timeline = page.locator('os-timeline');
  const wide = (width: string) =>
    timeline.evaluate((element, size) => {
      element.style.flex = size ? 'none' : '';
      element.style.width = size;
    }, width);
  /** The toolbar's control with the focus, by its name; '⋯' for that button, null when none has it. */
  const focused = () =>
    timeline.evaluate((element) => {
      const active = element.shadowRoot?.activeElement;
      return active?.closest('.os-toolbar') ? active.getAttribute('name') || active.textContent : null;
    });
  await wide('500px');
  await more(page).focus();
  await wide('');
  await expect(more(page)).toBeHidden();
  await expect.poll(focused).not.toBeNull();
  const name = await focused();
  expect(name).not.toBe('⋯');
  await expect(control(page, String(name))).toBeVisible();
  await wide('500px');
  await expect(control(page, String(name))).toBeHidden();
  await expect.poll(focused).toBe('⋯');
});

test('done-when 17: the year view stays when the timeline narrows', async ({ page }) => {
  await open(page, 'locale=en&view=year&date=2026-12-14');
  await page.locator('os-timeline').evaluate((element) => {
    element.style.flex = 'none';
    element.style.width = '500px';
  });
  await expect(more(page)).toBeVisible();
  await more(page).click();
  await expect(control(page, 'view')).toHaveValue('year');
  expect(await viewChoices(page)).toEqual(['day', 'week', 'month', 'year']);
});

/** Takes `element` out of the page, gives it `width`, and puts it back where it was. */
async function reattach(page: Page, element: string, width: string): Promise<void> {
  await page.locator(element).evaluate((node, size) => {
    const parent = node.parentNode;
    const next = node.nextSibling;
    node.remove();
    (node as HTMLElement).style.flex = 'none';
    (node as HTMLElement).style.width = size;
    parent?.insertBefore(node, next);
  }, width);
}

test('a narrow timeline put back in a wide place widens', async ({ page }) => {
  await open(page, THIS_WEEK);
  await reattach(page, 'os-timeline', '500px');
  await expect(more(page)).toBeVisible();
  await reattach(page, 'os-timeline', '900px');
  await expect(narrow(page)).toHaveCount(0);
  await expect(control(page, 'today')).toBeVisible();
});

test('a narrow list put back in a wide place shows its columns again', async ({ page }) => {
  await openPage(page, '/demo/list', 'locale=en', 'Bob', 'os-list');
  await reattach(page, 'os-list', '500px');
  await expect(page.locator('os-list .os-narrow')).toHaveCount(1);
  await expect(page.locator('os-list .b-grid-header-text-content:visible')).toHaveCount(4);
  await reattach(page, 'os-list', '1000px');
  await expect(page.locator('os-list .os-narrow')).toHaveCount(0);
  await expect(page.locator('os-list .b-grid-header-text-content:visible', { hasText: 'End' })).toBeVisible();
});

test('a narrow form put back in a wide place lays out wide again', async ({ page }) => {
  await open(page, THIS_WEEK);
  await page.goto('/demo/form?locale=en');
  await page.locator('#new').click();
  const form = page.locator('os-booking-form');
  await expect(form.locator('h2')).toHaveText('New booking');
  await reattach(page, 'os-booking-form', '500px');
  await expect(form.locator('form.osf')).toHaveClass(/os-narrow/);
  await reattach(page, 'os-booking-form', '900px');
  await expect(form.locator('form.osf')).not.toHaveClass(/os-narrow/);
});

test('the filter panel closes when the timeline crosses 600 px, and its Clear keeps the ⋯ menu open', async ({
  page,
}) => {
  await open(page, THIS_WEEK);
  const timeline = page.locator('os-timeline');
  const panel = page.locator('os-timeline .os-filter-panel');
  await control(page, 'filter').click();
  await expect(panel).toBeVisible();
  await timeline.evaluate((element) => {
    element.style.flex = 'none';
    element.style.width = '500px';
  });
  await expect(more(page)).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect(control(page, 'filter')).toHaveAttribute('aria-expanded', 'false');

  await more(page).click();
  await control(page, 'filter').click();
  await expect(panel).toBeVisible();
  await control(page, 'filter-clear').click();
  await expect(more(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(panel).toBeVisible();

  await timeline.evaluate((element) => {
    element.style.width = '900px';
  });
  await expect(narrow(page)).toHaveCount(0);
  await expect(panel).toHaveCount(0);
  await expect(control(page, 'filter')).toHaveAttribute('aria-expanded', 'false');
});
