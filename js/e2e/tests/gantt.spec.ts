/**
 * `<os-gantt>` on a plain page with a server of its own in the page (gantt-page; M12 spec §5.1, §5.3, §11), in
 * Chromium, Firefox and WebKit: every gesture asked, answered, refused and given up, by mouse and by keyboard.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';

const ORIGIN = `http://127.0.0.1:${process.env.OS_E2E_GANTT_PORT}`;

/** `text` whatever spaces the browser's `Intl` puts around a range's dash. */
const span = (text: string) => new RegExp(`^${text.replace('–', '\\s?–\\s?')}$`);

/** What went wrong on the page, in any test: none may leave an error behind. */
const faults: string[] = [];

/** WebKit says so now and then when an element gets narrow or wide again: Bryntum's own doing, and harmless. */
const HARMLESS = 'ResizeObserver loop completed with undelivered notifications.';

test.beforeEach(({ page, browserName }) => {
  faults.length = 0;
  page.on('pageerror', (error) => {
    if (browserName !== 'webkit' || error.message !== HARMLESS) faults.push(String(error));
  });
  page.on('console', (message) => {
    if (message.type() === 'error') faults.push(message.text());
  });
});
test.afterEach(async ({ page }) => {
  expect(faults).toEqual([]);
  expect(await page.evaluate(() => window.hacked)).toBe(undefined);
});

const bar = (page: Page, id: string) => page.locator(`os-gantt .b-gantt-task-wrap[data-task-id="${id}"]`).first();
const row = (page: Page, id: string) =>
  page.locator(`os-gantt .b-grid-sub-grid-locked .b-grid-row[data-id="${id}"]`).first();
const cell = (page: Page, id: string, key: string) => row(page, id).locator(`[data-column="osg-${key}"]`);
const live = (page: Page) => page.locator('os-gantt .osg-live').first();
const toast = (page: Page) => page.locator('os-gantt .os-toast-text').first();

async function open(page: Page, query = ''): Promise<void> {
  await page.goto(`${ORIGIN}/?${query}`);
  await page.waitForFunction(() => window.page?.gantt.shadowRoot?.querySelector('.b-grid-row'));
  if (!query.includes('empty')) await expect(page.locator('os-gantt .b-gantt-task-wrap').first()).toBeVisible();
  await still(page);
}

/** Two frames in which nothing of Bryntum's own is due: its links come a moment after the bars. */
async function still(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((resolve) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 120)),
  );
}

async function box(target: Locator) {
  const found = await target.boundingBox();
  if (!found) throw new Error(`nothing drawn: ${target}`);
  return { ...found, right: found.x + found.width, middle: found.y + found.height / 2 };
}

const events = (page: Page) => page.evaluate(() => window.page.events);
const last = async (page: Page) => (await events(page)).at(-1);
const mode = (page: Page, now: 'yes' | 'no' | 'plain' | 'hold') =>
  page.evaluate((to) => {
    window.page.mode = to;
  }, now);

/** Presses at a place, moves in steps, and lets go unless told otherwise. */
async function pull(page: Page, from: [number, number], to: [number, number], letGo = true): Promise<void> {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 });
  await page.mouse.move(...to, { steps: 4 });
  if (letGo) await page.mouse.up();
}

/** How many days after today’s line a bar begins, wherever the chart was scrolled and however its axis grew. */
async function daysFromToday(page: Page, id: string): Promise<number> {
  const [line, { x, width }] = [await box(page.locator('os-gantt .osg-today')), await box(bar(page, id))];
  const task = await page.evaluate((of) => window.page.plan.tasks.find((one) => one.id === of)?.duration, id);
  return Math.round((x - line.x) / (width / (task ?? 1)));
}

/** How wide a day is now: a task of 10 days shows it. */
async function dayWidth(page: Page): Promise<number> {
  return (await box(bar(page, 'screens'))).width / 10;
}

const grab = async (page: Page, id: string): Promise<[number, number]> => {
  const at = await box(bar(page, id));
  return [at.x + at.width / 2, at.middle];
};

/**
 * Puts the pointer on a bar, as a hand does. Not by `hover()`: WebKit sometimes tells once more what was under the
 * pointer before, and `hover()` then tries again and first scrolls the bar to the edge of the window, its knob outside.
 */
const over = async (page: Page, id: string) => page.mouse.move(...(await grab(page, id)));

test.describe('a plan', () => {
  test('is drawn where its dates are, its names as text', async ({ page }) => {
    await open(page);
    const day = await dayWidth(page);
    const screens = await box(bar(page, 'screens'));
    const pages = await box(bar(page, 'pages'));
    expect(pages.x - screens.x).toBeCloseTo(10 * day, 0);
    expect(pages.width).toBeCloseTo(14 * day, 0);
    // The milestone at the end of 15 February stands where the 16th begins.
    const approved = await box(bar(page, 'approved'));
    expect(Math.abs(approved.x + approved.width / 2 - pages.x)).toBeLessThan(1.5);
    await expect(bar(page, 'pages').locator('.osg-name')).toHaveText('Pages <img src=x onerror="window.hacked=1">');
    await expect(cell(page, 'pages', 'name')).toContainText('Pages <img src=x');
    expect(await page.locator('os-gantt img').count()).toBe(0);
    await expect(bar(page, 'open')).toHaveCount(0);
    // How much is done, and the deadline at the end of its day.
    const done = await box(bar(page, 'screens').locator('.osg-done'));
    expect(done.width / screens.width).toBeCloseTo(0.4, 1);
    const deadline = await box(bar(page, 'screens').locator('.osg-deadline'));
    expect(Math.abs(deadline.x + deadline.width / 2 - (screens.x + 12 * day))).toBeLessThan(1);
  });

  test('shows a group’s own dates, wherever its tasks are', async ({ page }) => {
    await open(page, 'plan=big&zoom=month');
    const off = await page.evaluate(() => {
      const { gantt, plan } = window.page;
      const wrong: string[] = [];
      for (const wrap of gantt.shadowRoot?.querySelectorAll<HTMLElement>('.b-gantt-task-wrap') ?? []) {
        const task = plan.tasks.find((one) => one.id === wrap.dataset.taskId);
        const label = wrap.getAttribute('aria-label') ?? wrap.querySelector('[aria-label]')?.getAttribute('aria-label');
        if (task && !label?.includes(task.name)) wrong.push(`${task.id}: ${label}`);
      }
      return wrong;
    });
    expect(off).toEqual([]);
    expect(await page.locator('os-gantt .b-gantt-task-wrap').count()).toBeGreaterThan(8);
  });

  test('marks critical tasks only when asked', async ({ page }) => {
    await open(page);
    await expect(bar(page, 'screens').locator('.osg-mark-critical')).toHaveCount(0);
    await page.evaluate(() => {
      window.page.gantt.showCritical = true;
    });
    await expect(bar(page, 'screens').locator('.osg-mark-critical')).toHaveText('Critical');
    await expect(bar(page, 'tests').locator('.osg-mark-late')).toHaveText('Late');
    await expect(bar(page, 'tests').locator('.osg-mark-broken')).toHaveText('Link broken');
  });

  test('gives a milestone its color, as it does a bar', async ({ page }) => {
    await open(page);
    const give = (color: string | null) =>
      page.evaluate((color) => {
        const { gantt, plan } = window.page;
        gantt.apply({
          tasks: plan.tasks
            .filter(({ id }) => id === 'approved' || id === 'screens')
            .map((task) => ({ ...task, color })),
        });
      }, color);
    const diamond = () =>
      bar(page, 'approved')
        .locator('.b-gantt-task-content')
        .evaluate((element) => getComputedStyle(element, '::before').backgroundColor);
    const edge = () =>
      bar(page, 'screens')
        .locator('.b-gantt-task')
        .evaluate((element) => getComputedStyle(element).borderInlineStartColor);
    await give('#5b9a78');
    await expect.poll(edge).toBe('rgb(91, 154, 120)');
    await expect.poll(diamond).toBe('rgb(91, 154, 120)');
    await give(null);
    await expect.poll(edge).not.toBe('rgb(91, 154, 120)');
    expect(await diamond()).toBe(await edge());
  });

  test('has a line at today, as wide as the day, over the whole height and under the bars', async ({ page }) => {
    for (const zoom of ['week', 'day', 'month', 'quarter', 'year']) {
      await open(page, `zoom=${zoom}`);
      const day = await dayWidth(page);
      const [today, screens] = [await box(page.locator('os-gantt .osg-today')), await box(bar(page, 'screens'))];
      expect(Math.abs(today.x - (screens.x + 4 * day)), zoom).toBeLessThan(1.5); // 10 February, screens from the 6th
    }
    await expect(page.locator('os-gantt .osg-today-label')).toHaveText('Today');
  });

  test('goes to a day, and never shows today’s name cut off', async ({ page }) => {
    await open(page, 'zoom=day');
    const day = await dayWidth(page);
    const axis = await box(page.locator('os-gantt .b-timeline-sub-grid'));
    const line = page.locator('os-gantt .osg-today');
    const label = page.locator('os-gantt .osg-today-label');
    await page.evaluate(() => window.page.gantt.scrollToDate('2027-03-10'));
    await still(page);
    await page.evaluate(() => window.page.gantt.scrollToDate(window.page.gantt.today ?? ''));
    await still(page);
    const at = await box(line);
    expect(Math.abs(at.x - (axis.x + axis.width / 2))).toBeLessThan(day * 2);
    await expect(label).toBeVisible();
    // Scrolled until the line is just left of the view.
    await page.mouse.move(axis.x + axis.width / 2, axis.y + axis.height / 2);
    await page.mouse.wheel(at.x - axis.x + 12, 0);
    await still(page);
    await expect(label).toBeHidden();
  });

  test('keeps the middle of the chart where it is when it zooms', async ({ page }) => {
    await open(page, 'zoom=day');
    await page.evaluate(() => window.page.gantt.scrollToTask('live'));
    await still(page);
    const before = await box(bar(page, 'live'));
    await page.evaluate(() => {
      window.page.gantt.zoom = 'week';
    });
    await still(page);
    await expect(bar(page, 'live')).toBeInViewport();
    expect(Math.abs((await box(bar(page, 'live'))).x - before.x)).toBeLessThan(80);
  });

  /** The last day in view, as the live region says it after an arrow. */
  const lastShown = async (page: Page) =>
    Date.parse(((await live(page).textContent()) ?? '').split(/\s?–\s?/).at(-1) ?? '');
  const go = async (page: Page, by: 1 | -1) => {
    await page.evaluate((to) => window.page.gantt.scrollByPage(to), by);
    await still(page);
  };

  for (const zoom of ['week', 'day', 'quarter']) {
    test(`goes on by almost a screen, past the plan’s ends too, by ${zoom}`, async ({ page }) => {
      await open(page, `zoom=${zoom}`);
      const before = await box(bar(page, 'screens'));
      const { x, width } = await box(page.locator('os-gantt .b-timeline-sub-grid'));
      await go(page, 1);
      const moved = before.x - (await box(bar(page, 'screens'))).x;
      expect(moved).toBeGreaterThan(width * 0.5);
      expect(moved).toBeLessThan(width * 0.86);
      // Far past the last date there was, each press further than the one before.
      let last = await lastShown(page);
      for (let n = 0; n < 6; n += 1) {
        await go(page, 1);
        expect(await lastShown(page), `press ${n}`).toBeGreaterThan(last);
        last = await lastShown(page);
      }
      for (let n = 0; n < 12; n += 1) await go(page, -1);
      expect(await lastShown(page)).toBeLessThan(Date.parse('2027-02-01'));
      // And back: the bars are where they belong, in front of the same day.
      await page.evaluate(() => window.page.gantt.scrollToTask('screens'));
      await still(page);
      const again = await box(bar(page, 'screens'));
      expect(again.x).toBeGreaterThan(x - 1);
      expect(again.width).toBeCloseTo(before.width, 0);
    });
  }

  test('stays at the time it shows when it zooms far away from the plan', async ({ page }) => {
    await open(page, 'zoom=week');
    for (let n = 0; n < 6; n += 1) await go(page, 1);
    const there = await lastShown(page);
    await page.evaluate(() => {
      window.page.gantt.zoom = 'month';
    });
    await still(page);
    await go(page, -1);
    await go(page, 1);
    expect(Math.abs((await lastShown(page)) - there)).toBeLessThan(600 * 86_400_000);
  });

  test('goes no further back than 1970, and on again from there', async ({ page }) => {
    await open(page, 'zoom=year');
    const go = (by: 1 | -1, times: number) =>
      page.evaluate(
        ({ by, times }) => {
          for (let n = 0; n < times; n += 1) window.page.gantt.scrollByPage(by);
        },
        { by, times },
      );
    await go(-1, 40);
    await expect(live(page)).toHaveText(/^1 Jan 1970/, { timeout: 15_000 });
    await go(1, 1);
    await expect(live(page)).toHaveText(/197\d/);
    await expect(live(page)).not.toHaveText(/1970/);
  });

  test('tells which days are in view, after each move and zoom', async ({ page }) => {
    const shown = () =>
      page.evaluate(() => (window as unknown as { shown: { start: string; end: string }[] }).shown.at(-1));
    await open(page, 'zoom=week');
    await page.evaluate(() => {
      const told: unknown[] = [];
      Object.assign(window, { shown: told });
      window.page.gantt.addEventListener('os-gantt-shown', ({ detail }) => told.push(detail));
    });
    await go(page, 1);
    const first = await shown();
    await go(page, 1);
    const next = await shown();
    expect(next && first && next.start > first.start && next.end > first.end).toBe(true);
    expect(next?.start).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await page.evaluate(() => {
      window.page.gantt.zoom = 'day';
    });
    await still(page);
    const closer = await shown();
    expect(Date.parse(closer?.end ?? '') - Date.parse(closer?.start ?? '')).toBeLessThan(60 * 86_400_000);
  });

  test('tells the days that are in view where they begin and end at its edges', async ({ page }) => {
    await open(page, 'zoom=week');
    await page.evaluate(() => {
      const told: unknown[] = [];
      Object.assign(window, { shown: told });
      window.page.gantt.addEventListener('os-gantt-shown', ({ detail }) => told.push(detail));
    });
    await go(page, 1); // to the start of a week
    // As wide as whole weeks are, so that the last one ends with the view.
    await page.evaluate(() => {
      const root = window.page.gantt.shadowRoot as ShadowRoot;
      const view = (root.querySelector('.b-timeline-sub-grid') as HTMLElement).getBoundingClientRect();
      const ends = [...root.querySelectorAll('.b-sch-header-row.b-lowest .b-sch-header-time-axis-cell')].map(
        (cell) => cell.getBoundingClientRect().right,
      );
      const whole = Math.max(...ends.filter((right) => right <= view.right));
      const width = window.page.gantt.getBoundingClientRect().width - (view.right - whole);
      Object.assign(window.page.gantt.style, { display: 'block', width: `${width}px` });
    });
    await still(page);
    const shown = await page.evaluate(() =>
      (window as unknown as { shown: { start: string; end: string }[] }).shown.at(-1),
    );
    const days = (Date.parse(shown?.end ?? '') - Date.parse(shown?.start ?? '')) / 86_400_000 + 1;
    expect(days).toBeGreaterThan(7);
    expect(days % 7, JSON.stringify(shown)).toBe(0);
  });

  test('ends where the last of many quick presses leads', async ({ page }) => {
    await open(page, 'zoom=week');
    await page.evaluate(() => {
      for (let n = 0; n < 12; n += 1) window.page.gantt.scrollByPage(-1);
      for (let n = 0; n < 30; n += 1) window.page.gantt.scrollByPage(1);
      window.page.gantt.scrollToDate(window.page.gantt.today ?? '');
    });
    const view = await box(page.locator('os-gantt .b-timeline-sub-grid'));
    const off = async () => Math.abs((await box(page.locator('os-gantt .osg-today'))).x - view.x - view.width / 2);
    await expect.poll(off).toBeLessThan(90);
    await page.waitForTimeout(500);
    expect(await off()).toBeLessThan(90);
  });

  test('goes as far for quick presses as for slow ones', async ({ page }) => {
    const shown = async () => ((await live(page).textContent()) ?? '').trim();
    await open(page, 'zoom=week');
    for (let n = 0; n < 4; n += 1) {
      await page.evaluate(() => window.page.gantt.scrollByPage(1));
      await still(page);
    }
    const slow = await shown();
    await open(page, 'zoom=week');
    await page.evaluate(() => {
      for (let n = 0; n < 4; n += 1) window.page.gantt.scrollByPage(1);
    });
    await expect.poll(shown).toBe(slow);
  });

  /** What `scrollToDate` of Bryntum's widget does the next time, instead of its own. */
  const nextScroll = (page: Page, does: 'throw' | 'never end' | 'throw later') =>
    page.evaluate((how) => {
      const widget = window.page.bryntum();
      const { scrollToDate } = widget;
      widget.scrollToDate = () => {
        widget.scrollToDate = scrollToDate;
        if (how === 'never end') return new Promise(() => undefined);
        return new Promise((_, fail) => setTimeout(fail, how === 'throw' ? 0 : 60, new Error('a fault of ours')));
      };
    }, does);

  test('says it when a scroll fails, unless the chart was taken away, and scrolls on', async ({ page }) => {
    await open(page, 'zoom=week');
    await nextScroll(page, 'throw');
    await page.evaluate(() => window.page.gantt.scrollByPage(1));
    await expect.poll(() => faults.join()).toContain('a fault of ours');
    faults.length = 0;
    const before = await box(bar(page, 'screens'));
    await go(page, 1);
    expect((await box(bar(page, 'screens'))).x).toBeLessThan(before.x - 100);
    await nextScroll(page, 'throw later');
    await page.evaluate(async () => {
      const { gantt } = window.page;
      gantt.scrollByPage(1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      gantt.remove();
      await new Promise((resolve) => setTimeout(resolve, 80));
      document.body.append(gantt);
    });
    await expect(bar(page, 'screens')).toBeAttached();
  });

  test('scrolls on after a scroll that never ended', async ({ page }) => {
    await open(page, 'zoom=week');
    await nextScroll(page, 'never end');
    await page.evaluate(() => {
      window.page.gantt.scrollByPage(1);
      window.page.gantt.scrollToDate('2027-06-01');
    });
    const view = await box(page.locator('os-gantt .b-timeline-sub-grid'));
    await expect.poll(async () => (await box(page.locator('os-gantt .osg-today'))).x).toBeLessThan(view.x - 200);
  });

  test('goes to a day years away from the plan', async ({ page }) => {
    await open(page, 'zoom=day');
    await page.evaluate(() => {
      window.page.gantt.today = '2031-06-15';
      window.page.gantt.scrollToDate('2031-06-15');
    });
    await still(page);
    const line = await box(page.locator('os-gantt .osg-today'));
    const axis = await box(page.locator('os-gantt .b-timeline-sub-grid'));
    expect(Math.abs(line.x - (axis.x + axis.width / 2))).toBeLessThan(80);
  });

  for (const zone of ['America/Los_Angeles', 'Pacific/Kiritimati', 'Africa/Cairo']) {
    test.describe(`for a reader in ${zone}`, () => {
      test.use({ timezoneId: zone });

      test('has the same days, and a drag tells them', async ({ page }) => {
        await open(page, 'columns');
        await expect(cell(page, 'screens', 'start')).toHaveText('6 Feb 2027');
        await expect(cell(page, 'screens', 'end')).toHaveText('15 Feb 2027');
        await expect(cell(page, 'approved', 'end')).toHaveText('15 Feb 2027');
        const from = await grab(page, 'screens');
        await pull(page, from, [from[0] + 3 * (await dayWidth(page)), from[1]]);
        await expect.poll(() => last(page)).toEqual({ name: 'place', id: 'screens', start: '2027-02-09' });
        await expect(cell(page, 'screens', 'start')).toHaveText('9 Feb 2027');
      });

      test('has a time plan at its own clock', async ({ page }) => {
        await open(page, 'plan=times&columns');
        await expect(cell(page, 'doors', 'start')).toHaveText(/27 Mar 2027(,| at) 18:00/);
        await expect(bar(page, 'doors')).toBeVisible();
        await bar(page, 'doors').focus();
        await page.keyboard.press('Alt+ArrowRight');
        await expect.poll(() => last(page)).toEqual({ name: 'place', id: 'doors', start: '2027-03-27T17:05:00Z' });
        await expect(live(page)).toHaveText(/Doors: 27 Mar 2027(,| at) 18:05/);
      });
    });
  }
});

test.describe('marked periods', () => {
  const band = (page: Page, id: string) => page.locator(`os-gantt .osg-period[data-period="${id}"]`);
  const name = (page: Page, id: string) => page.locator(`os-gantt .osg-period-name[data-period="${id}"] > *`);
  const body = (page: Page) => page.locator('os-gantt .b-grid-body-container');
  const dates = (page: Page) => page.locator('os-gantt .b-horizontal-time-axis');

  test('run from their first to their last day behind the bars, over the whole height, at every zoom', async ({
    page,
  }) => {
    for (const zoom of ['day', 'week', 'month', 'quarter', 'year']) {
      await open(page, `periods&zoom=${zoom}`);
      const rows = await box(body(page));
      for (const [id, like] of [
        ['closed', 'pages'],
        ['fair', 'texts'],
      ] as const) {
        const [at, task] = [await box(band(page, id)), await box(bar(page, like))];
        expect(Math.abs(at.x - task.x), `${zoom} ${id}`).toBeLessThan(1.5);
        expect(Math.abs(at.right - task.right), `${zoom} ${id}`).toBeLessThan(1.5);
        expect(at.y, zoom).toBeCloseTo(rows.y, 0);
        expect(at.y + at.height, zoom).toBeGreaterThan(rows.y + rows.height - 2);
        // What lies on top where both are: the bar, also if the band took the pointer.
        const [x, y] = [task.x + Math.min(task.width / 2, 6), task.middle];
        const top = await page.evaluate(
          ([left = 0, down = 0]) => {
            const root = window.page.gantt.shadowRoot as ShadowRoot;
            for (const one of root.querySelectorAll<HTMLElement>('.osg-period')) one.style.pointerEvents = 'auto';
            return root.elementFromPoint(left, down)?.closest('.b-gantt-task-wrap') !== null;
          },
          [x, y],
        );
        expect(top, `${zoom} ${id}`).toBe(true);
      }
    }
  });

  test('have their names under the dates and over the rows, as text, and none on another', async ({ page }) => {
    for (const zoom of ['day', 'week', 'month', 'quarter', 'year']) {
      await open(page, `periods&zoom=${zoom}`);
      await expect(name(page, 'fair')).toHaveText('Trade fair <b>');
      const [fair, closed] = [await box(name(page, 'fair')), await box(name(page, 'closed'))];
      const [axis, rows] = [await box(dates(page)), await box(body(page))];
      for (const at of [fair, closed]) {
        expect(at.y, zoom).toBeGreaterThanOrEqual(axis.y + axis.height - 0.5);
        expect(at.y + at.height, zoom).toBeLessThanOrEqual(rows.y + 0.5);
        expect(at.width, zoom).toBeGreaterThan(40);
      }
      expect(Math.abs(closed.x - (await box(band(page, 'closed'))).x), zoom).toBeLessThan(5);
      expect(fair.y + fair.height <= closed.y + 0.5 || closed.y + closed.height <= fair.y + 0.5, zoom).toBe(true);
    }
  });

  test('keep the name of a long one in view', async ({ page }) => {
    await open(page, 'periods&zoom=day');
    await page.evaluate(() => window.page.gantt.scrollToDate('2027-03-10'));
    await still(page);
    const axis = await box(page.locator('os-gantt .b-timeline-sub-grid'));
    expect((await box(band(page, 'closed'))).x).toBeLessThan(axis.x - 20);
    const closed = await box(name(page, 'closed'));
    expect(closed.x).toBeGreaterThanOrEqual(axis.x - 0.5);
    expect(closed.right).toBeLessThan((await box(band(page, 'closed'))).right + 1);
  });

  test('come and go, and move no bar', async ({ page }) => {
    await open(page);
    const places = async () => {
      const top = (await box(body(page))).y;
      const all = await Promise.all(['screens', 'texts', 'live'].map((id) => box(bar(page, id))));
      return all.map(({ x, y, width }) => [x, y - top, width].map(Math.round));
    };
    const before = await places();
    const header = (await box(dates(page))).height;
    await expect(band(page, 'fair')).toHaveCount(0);
    await page.evaluate(() => {
      window.page.gantt.periods = window.page.plan.periods;
    });
    await expect(band(page, 'fair')).toBeVisible();
    await still(page);
    expect(await places()).toEqual(before);
    expect((await box(dates(page))).height).toBe(header);
    // Another date and another name.
    await page.evaluate(() => {
      const [, fair] = window.page.plan.periods;
      if (fair) window.page.gantt.periods = [{ ...fair, name: 'Fair', end: '2027-03-02' }];
    });
    await expect(name(page, 'fair')).toHaveText('Fair');
    await expect(band(page, 'closed')).toHaveCount(0);
    expect((await box(band(page, 'fair'))).right).toBeCloseTo((await box(bar(page, 'pages'))).right, 0);
    await page.evaluate(() => {
      window.page.gantt.periods = [];
    });
    await expect(band(page, 'fair')).toHaveCount(0);
    await still(page);
    expect(await places()).toEqual(before);
    expect((await box(body(page))).y).toBeCloseTo((await box(dates(page))).height, 0);
  });

  test('that begin before the axis move nothing the reader sees, and no task does that begins there', async ({
    page,
  }) => {
    const changes = {
      period: () => {
        window.page.gantt.periods = [
          { id: 'before', name: 'Before', color: null, start: '2026-12-07', end: '2027-02-05' },
        ];
      },
      'task and period': () => {
        const { gantt, plan } = window.page;
        gantt.apply({
          tasks: plan.tasks
            .filter(({ id }) => id === 'concept')
            .map((task) => ({ ...task, start: '2026-12-07', end: '2026-12-12' })),
        });
        // And one at the other end, in the same step.
        gantt.periods = [{ id: 'after', name: 'After', color: null, start: '2027-04-10', end: '2027-04-20' }];
      },
    };
    const width = () =>
      page.evaluate(
        () => window.page.gantt.shadowRoot?.querySelector('.b-grid-body-container .b-timeline-sub-grid')?.scrollWidth,
      );
    const seen = async () => (await box(bar(page, 'texts'))).x;
    for (const zoom of ['day', 'week']) {
      for (const [what, change] of Object.entries(changes)) {
        for (const day of ['2027-02-20', '2027-03-01']) {
          await open(page, `zoom=${zoom}`);
          await page.evaluate((to) => window.page.gantt.scrollToDate(to), day);
          await still(page);
          const [x, before] = [await seen(), await width()];
          await page.evaluate(change);
          await expect.poll(width, `${zoom}, ${what}`).toBeGreaterThan((before ?? 0) + 50);
          await still(page);
          expect(Math.abs((await seen()) - x), `${zoom}, ${what}, at ${day}`).toBeLessThan(1);
        }
      }
    }
  });

  test('stand where a time plan’s clock says', async ({ page }) => {
    for (const zoom of ['hour', 'day']) {
      await open(page, `plan=times&periods&zoom=${zoom}`);
      for (const [id, like] of [
        ['noise', 'concert'],
        ['night', 'strike'],
      ] as const) {
        const [at, task] = [await box(band(page, id)), await box(bar(page, like))];
        expect(Math.abs(at.x - task.x), `${zoom} ${id}`).toBeLessThan(1.5);
        expect(Math.abs(at.right - task.right), `${zoom} ${id}`).toBeLessThan(1.5);
      }
    }
    await expect(page.getByRole('list', { name: 'Marked periods' }).getByRole('listitem').first()).toHaveText(
      /^Loud: 27 Mar 2027(,| at) 19:30/,
    );
  });

  test('let the pointer through: bars are dragged and dates drawn across them', async ({ page }) => {
    await open(page, 'periods');
    const day = await dayWidth(page);
    const at = await box(name(page, 'closed'));
    const hit = await page.evaluate(
      ([x = 0, y = 0]) =>
        window.page.gantt.shadowRoot?.elementFromPoint(x, y)?.closest('.osg-period-name, .osg-period') ?? null,
      [at.x + 10, at.middle],
    );
    expect(hit).toBe(null);
    const fair = await box(band(page, 'fair'));
    const { middle } = await box(row(page, 'open'));
    await pull(page, [fair.x + day / 2, middle], [fair.x + 2.5 * day, middle]);
    await expect.poll(() => last(page)).toEqual({ name: 'draw', id: 'open', start: '2027-02-18', end: '2027-02-21' });
    await still(page);
    const from = await grab(page, 'texts');
    await pull(page, from, [from[0] + 2 * day, from[1]]);
    await expect.poll(() => last(page)).toEqual({ name: 'place', id: 'texts', start: '2027-02-20' });
  });

  test('are read out with their dates', async ({ page }) => {
    const said = (title: string) => page.getByRole('list', { name: title }).getByRole('listitem');
    await open(page, 'periods');
    await expect(said('Marked periods')).toHaveText([
      /^Site closed: 16 Feb\s?–\s?1 Mar 2027$/,
      /^Trade fair <b>: 18\s?–\s?24 Feb 2027$/,
    ]);
    await open(page, 'periods&locale=de');
    await expect(said('Markierte Zeiträume').last()).toHaveText(/^Trade fair <b>: 18\.\s?–\s?24\. Feb\.? 2027$/);
    await open(page);
    await expect(said('Marked periods')).toHaveCount(0);
  });

  test('are worded anew only when one has another name or other dates', async ({ page }) => {
    await open(page, 'periods');
    /** How many formats of dates and how many changes in the list it takes to do something to the chart. */
    const costs = (what: 'task' | 'same' | 'color' | 'name') =>
      page.evaluate(async (change) => {
        const { gantt, plan } = window.page;
        const list = gantt.shadowRoot?.querySelector('.osg-periods') as HTMLElement;
        let [formats, changes] = [0, 0];
        const counted = new MutationObserver((records) => {
          changes += records.length;
        });
        counted.observe(list, { childList: true, subtree: true, attributes: true, characterData: true });
        const Real = Intl.DateTimeFormat;
        Intl.DateTimeFormat = new Proxy(Real, {
          construct: (target, given) => {
            formats++;
            return Reflect.construct(target, given);
          },
        });
        try {
          const [first, ...more] = gantt.periods;
          if (!first) throw new Error('no periods');
          if (change === 'task') {
            const texts = plan.tasks.filter(({ id }) => id === 'texts');
            gantt.apply({ tasks: texts.map((task) => ({ ...task, progress: 50 })) });
          } else if (change === 'same') gantt.periods = [{ ...first }, ...more];
          else if (change === 'color') gantt.periods = [{ ...first, color: '#c62828' }, ...more];
          else gantt.periods = [{ ...first, name: 'Closed' }, ...more];
          await new Promise((resolve) => setTimeout(resolve, 250));
        } finally {
          Intl.DateTimeFormat = Real;
          counted.disconnect();
        }
        return { formats, changes };
      }, what);
    await page.evaluate(() => {
      const day = (n: number) => new Date(Date.UTC(2027, 1, 1 + n)).toISOString().slice(0, 10);
      window.page.gantt.periods = Array.from({ length: 60 }, (_, n) => ({
        id: `p${n}`,
        name: `Period ${n}`,
        color: null,
        start: day(n),
        end: day(n + 2),
      }));
    });
    await still(page);
    await expect(page.getByRole('list', { name: 'Marked periods' }).getByRole('listitem')).toHaveCount(60);
    for (const what of ['task', 'same', 'color'] as const) {
      const { formats, changes } = await costs(what);
      expect(changes, what).toBe(0);
      expect(formats, what).toBeLessThan(40); // those of the row and the bar that changed
    }
    expect((await costs('name')).changes).toBeGreaterThan(0);
    await expect(page.getByRole('list', { name: 'Marked periods' }).getByRole('listitem').first()).toHaveText(
      /^Closed: 1/,
    );
  });

  test('can be told by their name and their edges where the system says the colors', async ({ page, browserName }) => {
    test.skip(browserName === 'webkit', 'it has no forced colors');
    await page.emulateMedia({ forcedColors: 'active' });
    await open(page, 'periods');
    expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(true);
    const look = await band(page, 'closed').evaluate((element) => {
      const { borderInlineStartWidth, borderInlineEndWidth, borderInlineStartColor, color, borderInlineStyle } =
        getComputedStyle(element);
      return {
        widths: [borderInlineStartWidth, borderInlineEndWidth],
        style: borderInlineStyle,
        sameAsText: borderInlineStartColor === color,
      };
    });
    // A column line is thin and solid, of the same color, and may be in the same place.
    expect(look).toEqual({ widths: ['3px', '3px'], style: 'dashed', sameAsText: true });
    await expect(name(page, 'closed')).toBeVisible();
    // Its name is underlined for as long as it lasts.
    const line = page.locator('os-gantt .osg-period-name[data-period="closed"]');
    expect(await line.evaluate((element) => getComputedStyle(element).borderBlockEndWidth)).toBe('2px');
    expect((await box(line)).right).toBeCloseTo((await box(band(page, 'closed'))).right, 0);
  });
});

test.describe('a bar', () => {
  test('dropped elsewhere waits there, paler, and stays on a yes', async ({ page }) => {
    await open(page);
    await mode(page, 'hold');
    const day = await dayWidth(page);
    const before = await box(bar(page, 'texts'));
    const from = await grab(page, 'texts');
    await pull(page, from, [from[0] + 4 * day, from[1]]);
    await expect(bar(page, 'texts')).toHaveClass(/osg-pending/);
    expect((await box(bar(page, 'texts'))).x).toBeCloseTo(before.x + 4 * day, 0);
    expect(await last(page)).toEqual({ name: 'place', id: 'texts', start: '2027-02-22' });
    await page.evaluate(() => window.page.settle(true));
    await expect(bar(page, 'texts')).not.toHaveClass(/osg-pending/);
    expect((await box(bar(page, 'texts'))).x).toBeCloseTo(before.x + 4 * day, 0);
    await expect(live(page)).toHaveText(span('Texts: 22–28 Feb 2027'));
  });

  test('goes back on a no, and the message shows as text', async ({ page }) => {
    await open(page);
    await mode(page, 'no');
    const before = await box(bar(page, 'texts'));
    const from = await grab(page, 'texts');
    await pull(page, from, [from[0] + 60, from[1]]);
    await expect(toast(page)).toHaveText('Held by <b>Foundation</b>, which ends on 5 March.');
    await expect.poll(async () => (await box(bar(page, 'texts'))).x).toBeCloseTo(before.x, 0);
    await expect(bar(page, 'texts')).not.toHaveClass(/osg-pending/);
    // And the next drag works as the first.
    await mode(page, 'yes');
    await pull(page, from, [from[0] + 3 * (await dayWidth(page)), from[1]]);
    await expect.poll(() => last(page)).toEqual({ name: 'place', id: 'texts', start: '2027-02-21' });
  });

  test('stays where a host that only says yes agreed to it', async ({ page }) => {
    await open(page);
    await mode(page, 'plain');
    const day = await dayWidth(page);
    const before = await box(bar(page, 'texts'));
    const from = await grab(page, 'texts');
    await pull(page, from, [from[0] + 4 * day, from[1]]);
    await expect(live(page)).toHaveText(span('Texts: 22–28 Feb 2027'));
    expect((await box(bar(page, 'texts'))).x).toBeCloseTo(before.x + 4 * day, 0);
  });

  test('pulled at its end or its start gets longer, and keeps its other side', async ({ page }) => {
    await open(page);
    const day = await dayWidth(page);
    let at = await box(bar(page, 'texts'));
    await pull(page, [at.right - 3, at.middle], [at.right - 3 + 2 * day, at.middle]);
    await expect.poll(() => last(page)).toEqual({ name: 'place', id: 'texts', end: '2027-02-27', duration: 9 });
    await expect(live(page)).toHaveText(span('Texts: 18–26 Feb 2027'));
    const right = (await box(bar(page, 'texts'))).right;
    at = await box(bar(page, 'texts'));
    await pull(page, [at.x + 3, at.middle], [at.x + 3 - 3 * day, at.middle]);
    await expect
      .poll(() => last(page))
      .toEqual({ name: 'place', id: 'texts', start: '2027-02-15', end: '2027-02-27', duration: 12 });
    await expect(live(page)).toHaveText(span('Texts: 15–26 Feb 2027'));
    expect((await box(bar(page, 'texts'))).right).toBeCloseTo(right, 0);
  });

  test('pulled at its end goes back after Escape, and is a step long at least', async ({ page }) => {
    await open(page);
    const before = await box(bar(page, 'texts'));
    await pull(page, [before.right - 3, before.middle], [before.right + 70, before.middle], false);
    expect((await box(bar(page, 'texts'))).width).toBeGreaterThan(before.width + 50);
    await page.keyboard.press('Escape');
    expect((await box(bar(page, 'texts'))).width).toBeCloseTo(before.width, 0);
    await page.mouse.up();
    await still(page);
    expect(await events(page)).toEqual([]);
    await pull(page, [before.right - 3, before.middle], [before.x - 60, before.middle]);
    await expect.poll(() => last(page)).toEqual({ name: 'place', id: 'texts', end: '2027-02-19', duration: 1 });
  });

  test('pulled at its start goes back on a no, after Escape, and when the window loses the pointer', async ({
    page,
  }) => {
    await open(page);
    await mode(page, 'no');
    const before = await box(bar(page, 'texts'));
    const from: [number, number] = [before.x + 3, before.middle];
    await pull(page, from, [from[0] - 70, from[1]]);
    await expect(toast(page)).toBeVisible();
    await expect.poll(async () => (await box(bar(page, 'texts'))).width).toBeCloseTo(before.width, 0);
    const asked = (await events(page)).length;
    await pull(page, from, [from[0] - 70, from[1]], false);
    await expect(page.locator('os-gantt .osg-tip')).toBeVisible();
    await page.keyboard.press('Escape');
    expect((await box(bar(page, 'texts'))).width).toBeCloseTo(before.width, 0);
    await expect(page.locator('os-gantt .osg-tip')).toHaveCount(0);
    await page.mouse.up();
    await pull(page, from, [from[0] - 70, from[1]], false);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    expect((await box(bar(page, 'texts'))).width).toBeCloseTo(before.width, 0);
    await page.mouse.up();
    expect((await events(page)).length).toBe(asked);
  });

  test('of a task that isn’t the reader’s stays put, and so does all in a read-only plan', async ({ page }) => {
    await open(page);
    for (const query of ['', 'readonly']) {
      await open(page, query);
      const id = query ? 'texts' : 'held';
      const from = await grab(page, id);
      await pull(page, from, [from[0] + 60, from[1]]);
      const { x, middle } = await box(bar(page, id));
      await pull(page, [x + 3, middle], [x - 50, middle]);
      await still(page);
      expect((await events(page)).filter(({ name }) => name === 'place')).toEqual([]);
    }
    await expect(page.locator('os-gantt .osg-add')).toHaveCount(0);
  });

  test('keeps the changes of others until it’s let go and answered', async ({ page }) => {
    await open(page);
    await mode(page, 'hold');
    const day = await dayWidth(page);
    const concept = await box(bar(page, 'concept'));
    const from = await grab(page, 'texts');
    const change = (shift: number) =>
      page.evaluate((to) => {
        const { gantt, plan } = window.page;
        const move = (text: string | null) =>
          text && new Date(Date.parse(text) + to * 86_400_000).toISOString().slice(0, 10);
        const concept = plan.tasks.find((task) => task.id === 'concept');
        if (concept) gantt.apply({ tasks: [{ ...concept, start: move(concept.start), end: move(concept.end) }] });
      }, shift);
    await pull(page, from, [from[0] + 2 * day, from[1]], false);
    await change(1);
    await still(page);
    expect((await box(bar(page, 'concept'))).x).toBeCloseTo(concept.x, 0);
    await page.mouse.up();
    await change(3);
    await still(page);
    expect((await box(bar(page, 'concept'))).x).toBeCloseTo(concept.x, 0);
    await page.evaluate(() => window.page.settle(false, 'No'));
    await expect.poll(async () => (await box(bar(page, 'concept'))).x).toBeCloseTo(concept.x + 3 * day, 0);
  });

  test('lets the reader look elsewhere while it waits for its answer, and stays at its dates', async ({ page }) => {
    /** Far to the left and to the right, past both ends of the axis, and back to today. */
    const lookAround = async () => {
      await page.evaluate(() => {
        const { gantt } = window.page;
        for (let n = 0; n < 4; n += 1) gantt.scrollByPage(1);
      });
      await expect(live(page)).toHaveText(/[A-Z][a-z]{2} 202[78]/);
      const view = await box(page.locator('os-gantt .b-timeline-sub-grid'));
      const line = async () => (await box(page.locator('os-gantt .osg-today'))).x;
      await expect.poll(line).toBeLessThan(view.x - 2000);
      await page.evaluate(() => {
        const { gantt } = window.page;
        for (let n = 0; n < 8; n += 1) gantt.scrollByPage(-1);
      });
      await expect.poll(line).toBeGreaterThan(view.right + 1000);
      await page.evaluate(() => window.page.gantt.scrollToDate(window.page.gantt.today ?? ''));
      await expect.poll(async () => Math.abs((await line()) - view.x - view.width / 2)).toBeLessThan(90);
      await still(page);
    };
    await open(page);
    await mode(page, 'hold');
    const day = await dayWidth(page);

    // Dragged.
    const from = await grab(page, 'texts');
    await pull(page, from, [from[0] + 3 * day, from[1]]);
    await expect(bar(page, 'texts')).toHaveClass(/osg-pending/);
    await lookAround();
    await expect(bar(page, 'texts')).toHaveClass(/osg-pending/);
    expect(await daysFromToday(page, 'texts')).toBe(11);
    await page.evaluate(() => window.page.settle(true));
    await expect(bar(page, 'texts')).not.toHaveClass(/osg-pending/);
    expect(await daysFromToday(page, 'texts')).toBe(11);

    // Drawn below the last row.
    const today = async () => (await box(page.locator('os-gantt .osg-today'))).x;
    const free = (await box(row(page, 'osg-add-a-task'))).y + 70;
    const ghost = page.locator('os-gantt .osg-ghost');
    await pull(page, [(await today()) + 2.5 * day, free], [(await today()) + 5.5 * day, free]);
    await expect(ghost).toHaveClass(/osg-pending/);
    await lookAround();
    expect(Math.abs((await box(ghost)).x - (await today()) - 2 * day)).toBeLessThan(1.5);
    await page.evaluate(() => window.page.settle(false, 'No'));
    await expect(ghost).toHaveCount(0);

    // Drawn on a row without dates, where Bryntum itself holds the bar.
    const { middle } = await box(row(page, 'open'));
    await pull(page, [(await today()) + 2.5 * day, middle], [(await today()) + 5.5 * day, middle]);
    await expect(bar(page, 'open')).toHaveClass(/osg-pending/);
    await lookAround();
    expect(Math.abs((await box(bar(page, 'open'))).x - (await today()) - 2 * day)).toBeLessThan(1.5);
    await page.evaluate(() => window.page.settle(true));
    await expect(bar(page, 'open')).not.toHaveClass(/osg-pending/);
    expect(await daysFromToday(page, 'open')).toBe(2);
    await expect(cell(page, 'open', 'start')).toHaveText('12 Feb 2027');

    // A pulled link.
    await still(page);
    await over(page, 'screens');
    const knob = await box(bar(page, 'screens').locator('.b-sch-terminal-end'));
    const onto = await box(bar(page, 'pages'));
    await pull(page, [knob.x + knob.width / 2, knob.middle], [onto.x + 20, onto.middle]);
    await expect.poll(async () => (await last(page))?.name).toBe('link');
    await lookAround();
    await page.evaluate(() => window.page.settle(true));
    await expect(live(page)).toHaveText(/^Linked: Screens to Pages/);
    await mode(page, 'yes');
    const again = await grab(page, 'texts');
    await pull(page, again, [again[0] + day, again[1]]);
    await expect.poll(() => last(page)).toEqual({ name: 'place', id: 'texts', start: '2027-02-22' });
  });

  test('that waits keeps nobody from a task that is there, and one that isn’t is shown with the answer', async ({
    page,
  }) => {
    await open(page, 'zoom=day');
    await mode(page, 'hold');
    await bar(page, 'texts').focus();
    await page.keyboard.press('Alt+ArrowRight');
    await page.evaluate(() => window.page.gantt.scrollToTask('live'));
    await expect(bar(page, 'live')).toBeInViewport();
    const far = { start: '2027-09-01', end: '2027-09-06', duration: 5 };
    const add = (id: string) =>
      page.evaluate(
        ({ id, far }) => {
          const { gantt, plan } = window.page;
          const held = plan.tasks.find((one) => one.id === 'held');
          if (held) gantt.apply({ tasks: [{ ...held, ...far, id, name: id }] });
          gantt.scrollToTask(id);
        },
        { id, far },
      );
    await add('far');
    await still(page);
    await expect(bar(page, 'live')).toBeInViewport();
    await page.evaluate(() => window.page.settle(true));
    await expect(bar(page, 'far')).toBeInViewport();
    // The reader went elsewhere since: there they stay.
    await bar(page, 'far').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.page.gantt.scrollToTask('texts'));
    await expect(bar(page, 'texts')).toBeInViewport();
    await bar(page, 'texts').focus();
    await page.keyboard.press('Alt+ArrowRight');
    await add('farther');
    await page.evaluate(() => window.page.gantt.scrollToTask('screens'));
    await expect(bar(page, 'screens')).toBeInViewport();
    await page.evaluate(() => window.page.settle(true));
    await expect(row(page, 'farther')).toBeAttached();
    await still(page);
    await expect(bar(page, 'screens')).toBeInViewport();
  });

  test('of a task deleted in the hand is gone afterwards, and the next drag works', async ({ page }) => {
    await open(page);
    const day = await dayWidth(page);
    const from = await grab(page, 'texts');
    await pull(page, from, [from[0] + 2 * day, from[1]], false);
    await page.evaluate(() => window.page.gantt.apply({ deletedTasks: ['texts'] }));
    await still(page);
    await expect(bar(page, 'texts')).toHaveCount(1);
    await page.mouse.up();
    await expect(bar(page, 'texts')).toHaveCount(0);
    await expect(row(page, 'texts')).toHaveCount(0);
    const next = await grab(page, 'concept');
    await pull(page, next, [next[0] + 2 * day, next[1]]);
    await expect.poll(() => last(page)).toEqual({ name: 'place', id: 'concept', start: '2027-02-03' });
  });

  test('without an answer goes back, and the plan goes on', async ({ page }) => {
    await page.clock.install();
    await page.goto(`${ORIGIN}/`);
    await page.clock.runFor(1000);
    await expect(bar(page, 'texts')).toBeVisible();
    await page.clock.runFor(1000);
    await mode(page, 'hold');
    const before = await box(bar(page, 'texts'));
    const from = await grab(page, 'texts');
    await pull(page, from, [from[0] + 60, from[1]]);
    await page.clock.runFor(1000);
    await expect(bar(page, 'texts')).toHaveClass(/osg-pending/);
    await page.clock.runFor(31_000);
    await expect(toast(page)).toHaveText(/^No answer came/);
    await page.clock.runFor(1000);
    await expect(bar(page, 'texts')).not.toHaveClass(/osg-pending/);
    await expect.poll(async () => (await box(bar(page, 'texts'))).x).toBeCloseTo(before.x, 0);
  });

  test('is as long as the zoom says, whichever it was before, and never shows nothing', async ({ page }) => {
    await open(page, 'zoom=month');
    const widths = { day: 40, week: 12, month: 110 / 28, quarter: 130 / 90 };
    for (const zoom of ['week', 'day', 'month', 'quarter', 'week'] as const) {
      await page.evaluate((to) => {
        window.page.gantt.zoom = to;
      }, zoom);
      await expect.poll(async () => (await dayWidth(page)) / widths[zoom], zoom).toBeCloseTo(1, 1);
      const seen = await page.evaluate(() => {
        const root = window.page.gantt.shadowRoot;
        const view = root?.querySelector('.b-grid-sub-grid-normal')?.getBoundingClientRect();
        const bars = [...(root?.querySelectorAll('.b-gantt-task-wrap') ?? [])].map((one) =>
          one.getBoundingClientRect(),
        );
        return bars.filter(({ left, right }) => view && right > view.left + 20 && left < view.right - 20).length;
      });
      expect(seen, zoom).toBeGreaterThan(3);
    }
  });

  /** Each after another one that it may be chosen from: what a zoom shows depended on the one before. */
  const ZOOMED = {
    days: ['day', 'year', 'quarter', 'year', 'month', 'day', 'week', 'year', 'day'],
    times: ['day', 'hour', 'week', 'day', 'week', 'month', 'week', 'quarter', 'day', 'year', 'hour'],
  } as const;
  /** How wide a day is, in pixels, and how far it may be off. */
  const DAY_WIDTH = { hour: 1440, day: 40, week: 12, month: 110 / 30, quarter: 130 / 91, year: 52 / 91 };
  for (const [plan, zooms] of Object.entries(ZOOMED)) {
    test(`stays in view at every zoom of a plan of ${plan}`, async ({ page }) => {
      await open(page, plan === 'times' ? 'plan=times' : 'zoom=month');
      const [first, last, days] = plan === 'times' ? ['doors', 'strike', 7 / 24] : ['screens', 'pages', 10];
      for (const zoom of zooms) {
        await page.evaluate((to) => {
          window.page.gantt.zoom = to;
        }, zoom);
        await still(page);
        const view = await box(page.locator('os-gantt .b-timeline-sub-grid'));
        const [one, other] = [await box(bar(page, first)), await box(bar(page, last))];
        expect(one.x, zoom).toBeLessThan(view.right);
        expect(other.right, zoom).toBeGreaterThan(view.x);
        expect(Math.abs(other.x - one.x - days * DAY_WIDTH[zoom]), zoom).toBeLessThan(3);
      }
    });
  }

  test('keeps its time of day when it is dragged at a zoom too small for minutes', async ({ page }) => {
    // at 19:30; a day is 40 and 12 pixels wide
    for (const [zoom, by, day] of [
      ['day', -40, 26],
      ['week', -24, 25],
    ] as const) {
      await open(page, `plan=times&zoom=${zoom}`);
      await page.evaluate(() => window.page.gantt.scrollToTask('concert')); // away from the edge, where a drag scrolls
      await still(page);
      const from = await grab(page, 'concert');
      await pull(page, from, [from[0] + by, from[1]]);
      await expect
        .poll(() => last(page), zoom)
        .toEqual({ name: 'place', id: 'concert', start: `2027-03-${day}T18:30:00Z` });
    }
  });

  test('pulled at an end goes by the zoom’s steps from where that was', async ({ page }) => {
    // A day is 40 pixels wide, then about 3.6; the steps are an hour and a day.
    for (const [zoom, later, earlier] of [
      ['day', '2027-05-07T05:15:00Z', '2027-03-27T13:30:00Z'],
      ['month', '2027-05-10T21:15:00Z', '2027-03-24T18:30:00Z'],
    ] as const) {
      await open(page, `plan=times&zoom=${zoom}`);
      await page.evaluate(() => {
        const { gantt, plan } = window.page;
        const concert = plan.tasks.find(({ id }) => id === 'concert');
        if (!concert) throw new Error('not the plan');
        const tour = { ...concert, id: 'tour', name: 'Tour', parentId: null, end: '2027-05-06T21:15:00Z' };
        plan.tasks.push(tour);
        gantt.apply({ tasks: [tour] });
        gantt.scrollToDate(tour.end);
      });
      await still(page);
      let at = await box(bar(page, 'tour'));
      await pull(page, [at.right - 3, at.middle], [at.right + 10, at.middle]);
      await expect.poll(async () => (await last(page))?.end, zoom).toBe(later);
      await page.evaluate(() => window.page.gantt.scrollToDate('2027-03-27T18:30:00Z'));
      await still(page);
      at = await box(bar(page, 'tour'));
      await pull(page, [at.x + 3, at.middle], [at.x - 6, at.middle]);
      await expect.poll(async () => (await last(page))?.start, zoom).toBe(earlier);
    }
  });

  test('pulled past its other end keeps a step of the zoom’s, or as much as it has', async ({ page }) => {
    await open(page, 'plan=times&zoom=hour');
    const doors = await box(bar(page, 'doors'));
    await pull(page, [doors.right - 3, doors.middle], [doors.x - 90, doors.middle]);
    await expect
      .poll(() => last(page))
      .toEqual({ name: 'place', id: 'doors', end: '2027-03-27T17:05:00Z', duration: 5 });
    await open(page, 'plan=times&zoom=day');
    await page.evaluate(() => {
      const { gantt, plan } = window.page;
      const concert = plan.tasks.find(({ id }) => id === 'concert');
      if (concert) gantt.apply({ tasks: [{ ...concert, end: '2027-03-28T20:45:00Z' }] });
    });
    await still(page);
    const concert = await box(bar(page, 'concert'));
    await pull(page, [concert.right - 3, concert.middle], [concert.x - 30, concert.middle]);
    // From 19:30 on Berlin's clock to 22:45 a day later: by whole hours back to 19:45, as 18:45 would leave nothing.
    await expect.poll(async () => (await last(page))?.end).toBe('2027-03-27T18:45:00Z');
  });

  test('moves by whole weeks where a day is less than a pixel wide', async ({ page }) => {
    await open(page, 'zoom=year');
    await page.evaluate(() => window.page.gantt.scrollToTask('pages'));
    await still(page);
    const from = await grab(page, 'pages');
    await pull(page, from, [from[0] + 20, from[1]]);
    await expect.poll(() => last(page)).toEqual({ name: 'place', id: 'pages', start: '2027-03-23' }); // 5 weeks
  });

  test('zoomed out snaps to a day still', async ({ page }) => {
    await open(page, 'zoom=quarter');
    const from = await grab(page, 'pages');
    await pull(page, from, [from[0] + 20, from[1]]);
    await expect.poll(async () => (await last(page))?.name).toBe('place');
    const { start } = (await last(page)) as { start: string };
    const days = (Date.parse(start) - Date.parse('2027-02-16')) / 86_400_000;
    expect(days).toBeCloseTo(20 / (130 / 91), -0.5);
  });

  test('on its way is given up when the window loses the pointer, and all of our own gestures are', async ({
    page,
  }) => {
    await open(page);
    const name = await box(cell(page, 'texts', 'name'));
    const free = (await box(row(page, 'osg-add-a-task'))).y + 70;
    const at = await box(bar(page, 'texts'));
    const gestures: [[number, number], [number, number], string][] = [
      [[at.x + 3, at.middle], [at.x - 60, at.middle], '.osg-tip'],
      [[at.x, free], [at.x + 90, free], '.osg-ghost'],
      [[name.x + 90, name.middle], [name.x + 90, name.middle + 50], '.osg-drop'],
    ];
    for (const [from, to, shown] of gestures) {
      await pull(page, from, to, false);
      await expect(page.locator(`os-gantt ${shown}`)).toBeVisible();
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      await expect(page.locator(`os-gantt ${shown}`)).toHaveCount(0);
      await page.mouse.move(to[0] + 20, to[1]);
      await page.mouse.up();
    }
    expect(await events(page)).toEqual([]);
  });

  test('is given up with Escape wherever the focus is, and so are drawn dates and a pulled link', async ({ page }) => {
    await open(page);
    const at = await box(bar(page, 'concept'));
    const undated = await box(row(page, 'open'));
    // A dialog around the chart would close with an Escape that reaches it.
    await page.evaluate(() => {
      document.body.addEventListener('keydown', ({ key }) => key === 'Escape' && window.page.events.push({ key }));
    });
    for (const focus of ['a bar', 'a cell', 'a bar that was moved']) {
      if (focus === 'a cell') await cell(page, 'texts', 'name').click();
      else if (focus === 'a bar') await page.mouse.click(...(await grab(page, 'texts')));
      else {
        const from = await grab(page, 'texts');
        await pull(page, from, [from[0] + 30, from[1]]);
        await expect.poll(async () => (await last(page))?.name).toBe('place');
        await expect(bar(page, 'texts')).not.toHaveClass(/osg-pending/);
      }
      const before = await events(page);
      for (const [from, to] of [
        [await grab(page, 'concept'), [at.x + 90, at.middle]],
        [
          [at.x + 20, undated.middle],
          [at.x + 90, undated.middle],
        ],
      ] as [[number, number], [number, number]][]) {
        await pull(page, from, to, false);
        await page.keyboard.press('Escape');
        await still(page);
        await page.mouse.up();
        await still(page);
        expect(await events(page), focus).toEqual(before);
        await expect(bar(page, 'open')).toHaveCount(0);
        expect((await box(bar(page, 'concept'))).x, focus).toBeCloseTo(at.x, 0);
      }
      await over(page, 'concept');
      const knob = await box(bar(page, 'concept').locator('.b-sch-terminal-end'));
      const to = await box(bar(page, 'pages'));
      await pull(page, [knob.x + knob.width / 2, knob.middle], [to.x + 20, to.middle], false);
      await page.keyboard.press('Escape');
      await still(page);
      await page.mouse.up();
      await still(page);
      expect(await events(page), focus).toEqual(before);
    }
  });

  test('gripped while it still glides back stands where its dates are, if nothing comes of it', async ({ page }) => {
    await open(page);
    const before = await box(bar(page, 'pages'));
    const wait = (ms: number) => page.waitForTimeout(ms);
    for (const ms of [0, 40, 100]) {
      for (const how of ['Escape', 'the same day']) {
        await mode(page, 'no');
        const from = await grab(page, 'pages');
        await pull(page, from, [from[0] - 60, from[1]]);
        await expect(toast(page)).toBeVisible();
        await wait(ms);
        const [x, y] = await grab(page, 'pages');
        await pull(page, [x, y], [x + (how === 'Escape' ? 40 : 4), y], false);
        if (how === 'Escape') await page.keyboard.press('Escape');
        await page.mouse.up();
        await wait(500);
        expect((await box(bar(page, 'pages'))).x, `${how} after ${ms} ms`).toBeCloseTo(before.x, 0);
      }
    }
  });

  test('held at the edge scrolls the chart, as a row and a new task do', async ({ page }) => {
    await open(page, 'plan=big&zoom=day');
    const scroller = page.locator('os-gantt .b-grid-body-container').first();
    const view = await box(scroller);
    const top = () => scroller.evaluate((element) => element.scrollTop);
    const name = await box(cell(page, 't3', 'name'));
    await pull(page, [name.x + 90, name.middle], [name.x + 90, view.y + view.height - 4], false);
    await expect.poll(top).toBeGreaterThan(200);
    await page.keyboard.press('Escape');
    await page.mouse.up();

    await open(page, 'zoom=day');
    const axis = page.locator('os-gantt .b-grid-sub-grid-normal').first();
    const left = () => axis.evaluate((element) => element.scrollLeft);
    const edge = await box(axis);
    const before = await left();
    const free = (await box(row(page, 'osg-add-a-task'))).y + 70;
    await pull(page, [edge.x + 200, free], [edge.right - 4, free], false);
    await expect.poll(left).toBeGreaterThan(before + 200);
    await expect
      .poll(async () => (await box(page.locator('os-gantt .osg-ghost'))).width)
      .toBeGreaterThan(edge.width - 200);
    await page.keyboard.press('Escape');
    await page.mouse.up();
  });

  test('scrolls the chart when it’s held at the edge', async ({ page }) => {
    await open(page, 'zoom=day');
    const axis = page.locator('os-gantt .b-grid-sub-grid-normal').first();
    const at = await box(bar(page, 'texts'));
    const edge = await box(axis);
    const before = await axis.evaluate((element) => element.scrollLeft);
    await page.mouse.move(at.x + 3, at.middle);
    await page.mouse.down();
    await page.mouse.move(edge.x + 30, at.middle, { steps: 4 });
    await expect.poll(() => axis.evaluate((element) => element.scrollLeft)).toBeLessThan(before);
    await page.keyboard.press('Escape');
    await page.mouse.up();
  });
});

test.describe('a new task', () => {
  test('is drawn in the free space below the last row', async ({ page }) => {
    await open(page);
    const day = await dayWidth(page);
    const screens = await box(bar(page, 'screens'));
    const y = (await box(row(page, 'osg-add-a-task'))).y + 70;
    await mode(page, 'hold');
    await pull(page, [screens.x + day / 2, y], [screens.x + 3.5 * day, y]);
    await expect(page.locator('os-gantt .osg-ghost.osg-pending')).toBeVisible();
    expect(await last(page)).toEqual({ name: 'draw', id: null, start: '2027-02-06', end: '2027-02-10' });
    await page.evaluate(() => window.page.settle(false, 'No'));
    await expect(page.locator('os-gantt .osg-ghost')).toHaveCount(0);
    await mode(page, 'yes');
    await pull(page, [screens.x + day / 2, y], [screens.x + 3.5 * day, y]);
    await expect(bar(page, 'new12')).toBeVisible();
    await expect(page.locator('os-gantt .osg-ghost')).toHaveCount(0);
    expect((await box(bar(page, 'new12'))).x).toBeCloseTo(screens.x, 0);
    await expect(live(page)).toHaveText('Task added');
    const asked = (await events(page)).length;
    await pull(page, [screens.x, y], [screens.x + 200, y], false);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(page.locator('os-gantt .osg-ghost')).toHaveCount(0);
    expect((await events(page)).length).toBe(asked);
  });

  test('is drawn by the zoom’s steps below the last row as on it', async ({ page }) => {
    for (const [zoom, whole] of [
      ['day', /^2027-0[34]-\d\dT\d\d:00:00Z$/],
      ['week', /^2027-0[34]-\d\dT\d\d:00:00Z$/],
      ['month', /^2027-0[2-5]-\d\dT2[23]:00:00Z$/], // midnight in Berlin
    ] as const) {
      await open(page, `plan=times&zoom=${zoom}`);
      await mode(page, 'hold');
      const lastRow = await box(row(page, 'osg-add-a-task'));
      const { x } = await box(page.locator('os-gantt .osg-today'));
      for (const y of [lastRow.middle, lastRow.y + 70]) {
        await pull(page, [x + 53, y], [x + 121, y]);
        await expect.poll(async () => (await last(page))?.name).toBe('draw');
        const { start, end } = (await last(page)) as { start: string; end: string };
        expect(start, zoom).toMatch(whole);
        expect(end, zoom).toMatch(whole);
        await page.evaluate(() => {
          window.page.settle(false);
          window.page.events.length = 0;
        });
        await still(page);
      }
    }
  });

  test('is drawn on the last row, and dates on a row without any', async ({ page }) => {
    await open(page);
    const day = await dayWidth(page);
    const screens = await box(bar(page, 'screens'));
    for (const [id, drawn] of [
      ['osg-add-a-task', 'new12'],
      ['open', 'open'],
    ] as const) {
      const { middle } = await box(row(page, id));
      await pull(page, [screens.x + day / 2, middle], [screens.x + 3.5 * day, middle]);
      await expect(bar(page, drawn)).toBeVisible();
      const asked = drawn === 'open' ? 'open' : null;
      expect(await last(page)).toEqual({ name: 'draw', id: asked, start: '2027-02-06', end: '2027-02-10' });
      await expect(bar(page, drawn)).not.toHaveClass(/osg-pending/);
      expect((await box(bar(page, drawn))).width).toBeCloseTo(4 * day, 0);
    }
    await expect(bar(page, 'osg-add-a-task')).toHaveCount(0);
  });

  test('is named in the last row, one after the other', async ({ page }) => {
    await open(page);
    await cell(page, 'osg-add-a-task', 'name').dblclick();
    await page.keyboard.type('Paint <b>');
    await page.keyboard.press('Enter');
    await expect(row(page, 'new12')).toContainText('Paint <b>');
    expect(await last(page)).toEqual({ name: 'draw', id: null, start: null, end: null, title: 'Paint <b>' });
    await expect(page.locator('os-gantt .osg-add')).toBeVisible();
    await page.keyboard.press('Enter');
    await page.keyboard.type('Clean');
    await page.keyboard.press('Enter');
    await expect(row(page, 'new13')).toContainText('Clean');
  });

  test('can be the first one of an empty plan', async ({ page }) => {
    await open(page, 'plan=empty');
    await cell(page, 'osg-add-a-task', 'name').dblclick();
    await page.keyboard.type('First');
    await page.keyboard.press('Enter');
    await expect(row(page, 'new0')).toContainText('First');
  });
});

test.describe('a link', () => {
  const knob = async (page: Page, id: string, side: 'start' | 'end'): Promise<[number, number]> => {
    await bar(page, id).hover();
    const at = await box(bar(page, id).locator(`.b-sch-terminal-${side}`));
    return [at.x + at.width / 2, at.y + at.height / 2];
  };

  test('is pulled neither from nor onto a task the reader can’t change', async ({ page }) => {
    await open(page);
    for (const [from, to] of [
      ['tests', 'held'],
      ['held', 'tests'],
    ] as const) {
      await bar(page, from).hover();
      const handle = bar(page, from).locator('.b-sch-terminal-end');
      if (!(await handle.isVisible())) continue;
      const start = await knob(page, from, 'end');
      const target = await box(bar(page, to));
      await pull(page, start, [target.x + 3, target.middle]);
      await still(page);
    }
    expect(await events(page)).toEqual([]);
  });

  test('is pulled from bar to bar, of all four types, and drawn once the host gives it', async ({ page }) => {
    await open(page);
    const types = [
      ['end', 'start', 'fs'],
      ['start', 'start', 'ss'],
      ['end', 'end', 'ff'],
      ['start', 'end', 'sf'],
    ] as const;
    for (const [from, to, type] of types) {
      const target = await box(bar(page, 'tests'));
      const start = await knob(page, 'pages', from);
      await page.mouse.move(...start);
      await page.mouse.down();
      await page.mouse.move(target.x + target.width / 2, target.middle, { steps: 6 });
      const end = await box(bar(page, 'tests').locator(`.b-sch-terminal-${to}`));
      await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 3 });
      await page.mouse.up();
      await expect.poll(() => last(page)).toEqual({ name: 'link', source: 'pages', target: 'tests', type });
      await expect(live(page)).toHaveText(/^Linked: Pages/);
    }
  });

  test('pulled right after another one ends where it is dropped', async ({ page }) => {
    await open(page);
    const pullTo = async (pause: number) => {
      const target = await box(bar(page, 'tests'));
      await page.mouse.move(...(await knob(page, 'pages', 'end')));
      await page.mouse.down();
      await page.mouse.move(target.x + target.width / 2, target.middle, { steps: 4 });
      const end = await box(bar(page, 'tests').locator('.b-sch-terminal-end'));
      await page.waitForTimeout(pause); // the line of the link before it goes after 200 ms
      await page.mouse.move(end.x + end.width / 2, end.middle);
      await page.mouse.up();
    };
    await pullTo(0);
    await expect.poll(async () => (await events(page)).length).toBe(1);
    await pullTo(250);
    await expect.poll(async () => (await events(page)).length).toBe(2);
    expect(await last(page)).toEqual({ name: 'link', source: 'pages', target: 'tests', type: 'ff' });
  });

  test('refused leaves nothing but the message', async ({ page }) => {
    await open(page);
    const lines = page.locator('os-gantt .b-sch-dependency:not(.b-click-area)');
    const before = await lines.count();
    await mode(page, 'no');
    const target = await grab(page, 'tests');
    const start = await knob(page, 'pages', 'end');
    await pull(page, start, target);
    await expect(toast(page)).toHaveText('Held by <b>Foundation</b>, which ends on 5 March.');
    await still(page);
    expect(await lines.count()).toBe(before);
  });

  test('is opened by a click', async ({ page }) => {
    await open(page);
    await page.locator('os-gantt .b-sch-dependency.osg-broken').first().dispatchEvent('click');
    await expect.poll(() => last(page)).toEqual({ name: 'open-link', id: 'l4' });
  });
});

test.describe('the table', () => {
  for (const width of [1280, 360, 320]) {
    test(`has what is in a group further in than its name, on every level, at ${width} pixels`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await open(page);
      await page.evaluate(() => {
        const { gantt, plan } = window.page;
        const inside = (id: string, parentId: string, group: boolean) => {
          const screens = plan.tasks.find((task) => task.id === 'screens');
          return screens ? [{ ...screens, id, name: 'Login and sign up', parentId, group }] : [];
        };
        gantt.tasks = plan.tasks.flatMap((task) =>
          task.id === 'screens'
            ? [{ ...task, group: true }, ...inside('phone', 'screens', true), ...inside('login', 'phone', false)]
            : [task],
        );
      });
      await still(page);
      /** Where a cell's words begin and how much room they have, and its group's arrow. */
      const at = async (id: string) => {
        const words = await box(cell(page, id, 'name').locator('.osg-cell, .osg-add > span'));
        const arrow = cell(page, id, 'name').locator('.b-tree-expander');
        return { ...words, arrow: (await arrow.count()) ? await box(arrow) : undefined };
      };
      const design = await at('design');
      const screens = await at('screens');
      for (const [group, child] of [
        ['design', 'concept'],
        ['design', 'screens'],
        ['screens', 'phone'],
        ['phone', 'login'],
      ] as const) {
        expect((await at(child)).x - (await at(group)).x, `${child} in ${group}`).toBeGreaterThanOrEqual(8);
      }
      // On one level the names begin at one place, with an arrow before them or without.
      expect(Math.abs((await at('concept')).x - screens.x)).toBeLessThan(1);
      expect(Math.abs((await at('held')).x - design.x)).toBeLessThan(1);
      expect(Math.abs((await at('osg-add-a-task')).x - design.x)).toBeLessThan(1);
      const arrows = [design, screens, await at('phone')].map(({ x, arrow }) => ({ x, arrow: arrow?.right ?? x + 1 }));
      for (const { x, arrow } of arrows) expect(arrow).toBeLessThanOrEqual(x);
      // On the third level there is still room for a dozen letters.
      expect((await at('phone')).width).toBeGreaterThan(80);
      // What is typed stands where the name did.
      for (const id of ['design', 'login', 'osg-add-a-task']) {
        const { x } = await at(id);
        await cell(page, id, 'name').locator('.osg-cell, .osg-add > span').dblclick();
        expect(Math.abs((await box(page.locator('os-gantt .b-editor'))).x - x), id).toBeLessThan(1.5);
        await page.keyboard.press('Escape');
        await expect(page.locator('os-gantt .b-editor')).toBeHidden();
      }
    });
  }

  test('takes a name, a number, a date and a choice', async ({ page }) => {
    await open(page, 'columns');
    const type = async (key: string, text: string) => {
      await cell(page, 'texts', key).dblclick();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
    };
    await type('name', 'Copy <i>');
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'name', value: 'Copy <i>' });
    await expect(cell(page, 'texts', 'name')).toHaveText('Copy <i>');
    await type('duration', '3');
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'duration', value: 3 });
    await expect(cell(page, 'texts', 'end')).toHaveText('20 Feb 2027');
    await type('start', '22/02/2027');
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'start', value: '2027-02-22' });
    await type('cost', '12.5');
    await expect(cell(page, 'texts', 'cost')).toHaveText('12.5');
    await cell(page, 'texts', 'owner').dblclick();
    await page.keyboard.press('ArrowDown');
    await page.getByRole('option', { name: 'Grace <i>H.</i>' }).click();
    await page.keyboard.press('Enter');
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'owner', value: 'grace' });
    await expect(cell(page, 'texts', 'owner')).toHaveText('Grace <i>H.</i>');
    await expect(live(page)).toHaveText('Copy <i>: Owner <b> changed');
  });

  test('shows what was typed, paler, until the answer, and the old value after a no', async ({ page }) => {
    await open(page);
    await mode(page, 'hold');
    await cell(page, 'texts', 'name').dblclick();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Other');
    await page.keyboard.press('Enter');
    await expect(cell(page, 'texts', 'name')).toHaveText('Other');
    await expect(cell(page, 'texts', 'name').locator('.osg-pending')).toBeVisible();
    await expect(bar(page, 'texts').locator('.osg-name')).toHaveText('Other');
    await page.evaluate(() => window.page.settle(false, 'Held by <b>others</b>'));
    await expect(toast(page)).toHaveText('Held by <b>others</b>');
    expect(await page.locator('os-gantt b').count()).toBe(0);
    await expect(cell(page, 'texts', 'name')).toHaveText('Texts');
    await expect(cell(page, 'texts', 'name').locator('.osg-pending')).toHaveCount(0);
    await expect(bar(page, 'texts').locator('.osg-name')).toHaveText('Texts');
  });

  test('asks for nothing that can’t be: no name, no start, a day that isn’t there, half a day', async ({ page }) => {
    await open(page, 'columns');
    const type = async (key: string, text: string) => {
      await cell(page, 'texts', key).dblclick();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
      await still(page);
    };
    for (const [key, text, shows] of [
      ['name', '', 'Texts'],
      ['name', '   ', 'Texts'],
      ['start', '', '18 Feb 2027'],
      ['end', '', '24 Feb 2027'],
      ['duration', '', '7 days'],
    ] as const) {
      await type(key, text);
      await expect(cell(page, 'texts', key)).toHaveText(shows);
    }
    for (const text of ['30/02/2027', '19/13/2027', '19 Feb 2027']) {
      await type('start', text);
      await expect(page.locator('os-gantt .b-editor input')).toHaveValue(text);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
    }
    expect(await events(page)).toEqual([]);
    await type('start', '18/2/27'); // the day it has, in a shorter form
    expect(await events(page)).toEqual([]);
    await expect(cell(page, 'texts', 'start')).toHaveText('18 Feb 2027');
    await type('duration', '2.4');
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'duration', value: 2 });
    await type('duration', '1 week 2 days');
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'duration', value: 9 });
    await type('duration', '2');
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'duration', value: 2 });
    // The host says why an end can't be before the start; the chart just holds still.
    await mode(page, 'no');
    await type('end', '01/01/2027');
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'end', value: '2027-01-02' });
    await expect(toast(page)).toBeVisible();
    await expect(cell(page, 'texts', 'end')).toHaveText('19 Feb 2027');
  });

  test('closes an editor that is left with something impossible in it, and never offers that itself', async ({
    page,
  }) => {
    await open(page, 'columns');
    const editor = page.locator('os-gantt .b-editor:not(.b-hidden) input');
    for (const [key, text] of [
      ['duration', '0'],
      ['duration', 'soon'],
      ['start', '31/02/2027'],
    ] as const) {
      const was = await cell(page, 'texts', key).innerText();
      for (const to of ['cell', 'free space', 'bar']) {
        await cell(page, 'texts', key).dblclick();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type(text);
        await page.keyboard.press('Enter');
        await expect(editor, 'stays to be corrected').toBeVisible();
        if (to === 'cell') await cell(page, 'live', 'owner').click();
        else if (to === 'bar') await bar(page, 'tests').click();
        else await page.mouse.click(1200, 690);
        await expect(editor, `${text}, then a click on a ${to}`).toHaveCount(0);
        await expect(cell(page, 'texts', key)).toHaveText(was);
        const label = key === 'start' ? 'Start' : 'Duration';
        await expect(toast(page)).toHaveText(`“${text}” doesn’t fit in “${label}”, and wasn’t saved.`);
        await page.locator('os-gantt .os-toast-close').click();
        await expect(toast(page)).toHaveCount(0);
      }
      await cell(page, 'texts', key).dblclick(); // who puts the old one back themselves knows
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type(text);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(editor).toHaveCount(0);
      await still(page);
      await expect(toast(page)).toHaveCount(0);
    }
    expect(await events(page)).toEqual([]);

    // An end before the start: the next cell doesn't start with a length below zero.
    await mode(page, 'hold');
    await cell(page, 'texts', 'end').dblclick();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('01/02/2027');
    await page.keyboard.press('Tab');
    await expect(cell(page, 'texts', 'duration').locator('input')).toBeVisible();
    expect(Number(await editor.inputValue())).toBeGreaterThan(0);
  });

  test('keeps what is typed while others add, delete and move rows', async ({ page }) => {
    const others = () =>
      page.evaluate(() => {
        const { gantt, plan } = window.page;
        const [first, tests] = [plan.tasks[0], plan.tasks.find(({ id }) => id === 'tests')];
        if (!first || !tests) throw new Error('not the plan');
        gantt.apply({
          tasks: [
            { ...tests, parentId: null, position: -2 },
            { ...first, id: 'added', name: 'Added', position: -1 },
          ],
          deletedTasks: ['concept', 'idea'],
        });
      });
    await open(page, 'columns');
    await cell(page, 'texts', 'name').dblclick();
    await page.keyboard.type('Half a name');
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
    await others();
    await still(page);
    await expect(page.locator('os-gantt .b-editor input')).toHaveValue('Half a name');
    await expect(cell(page, 'texts', 'name').locator('.b-editor')).toBeVisible();
    await page.keyboard.type('new ');
    await page.keyboard.press('Enter');
    const value = 'Half a new name';
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'name', value });
    await still(page);
    await expect(page.locator('os-gantt .b-editing')).toHaveCount(0);
    for (const id of ['tests', 'added', 'design', 'screens', 'build', 'pages', 'texts', 'open', 'held', 'live']) {
      await expect(cell(page, id, 'name').locator('.b-tree-cell-value'), id).not.toBeEmpty();
    }

    // And when the very task is deleted.
    await cell(page, 'held', 'start').dblclick();
    await page.evaluate(() => window.page.gantt.apply({ deletedTasks: ['held'] }));
    await expect(row(page, 'held')).toHaveCount(0);
    await expect(page.locator('os-gantt .b-editing')).toHaveCount(0);
    await expect(cell(page, 'live', 'name').locator('.b-tree-cell-value')).toHaveText('Go live');
  });

  for (const how of ['deleted', 'no longer among those shown', 'deleted with its group'] as const) {
    test(`asks for what is typed into a task that is ${how}, and the reader hears the answer`, async ({ page }) => {
      await open(page, 'columns');
      await mode(page, 'no');
      const go = (id: string, group: string) =>
        page.evaluate(
          ([gone, above, way]) => {
            const { gantt } = window.page;
            if (way === 'deleted') gantt.apply({ deletedTasks: [gone ?? ''] });
            else if (way === 'deleted with its group') gantt.apply({ deletedTasks: [above ?? ''] });
            else gantt.tasks = gantt.tasks.filter((task) => task.id !== gone);
          },
          [id, group, how],
        );
      const input = page.locator('os-gantt .b-cell-editor:not(.b-hidden) input');
      await cell(page, 'concept', 'name').dblclick(); // nothing is typed here
      await expect(input).toBeFocused();
      await go('concept', 'design');
      await expect(row(page, 'concept')).toHaveCount(0);
      await expect(input).toHaveCount(0);
      await still(page);
      expect(await events(page)).toEqual([]);

      await cell(page, 'texts', 'name').dblclick();
      await page.keyboard.type('Texts of stone');
      await go('texts', 'build');
      await page.keyboard.type(' and more', { delay: 30 });
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Enter');
      const asked = { name: 'edit', id: 'texts', key: 'name', value: 'Texts of stone' };
      await expect(toast(page)).toHaveText('Held by <b>Foundation</b>, which ends on 5 March.');
      await expect(row(page, 'texts')).toHaveCount(0);
      await expect(input).toHaveCount(0);
      await still(page);
      expect(await events(page)).toEqual([asked]); // and what was typed on went into no other task
      // The keyboard is still in the chart, and does what it always does.
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('F2');
      await expect(input).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(input).toHaveCount(0);
    });
  }

  test('asks for the new task whose name is typed as the last row goes', async ({ page }) => {
    await open(page, 'columns');
    await cell(page, 'osg-add-a-task', 'name').dblclick();
    await page.keyboard.type('Paint');
    await page.evaluate(() => {
      window.page.gantt.fixedOrder = true;
    });
    await expect.poll(() => events(page)).toEqual([{ name: 'draw', id: null, title: 'Paint', start: null, end: null }]);
    await expect(row(page, 'osg-add-a-task')).toHaveCount(0);
    await expect(live(page)).toHaveText('Task added');
    await expect(page.locator('os-gantt .b-tree-cell-value', { hasText: 'Paint' })).toHaveCount(1);
  });

  test('says it when something impossible was typed into a row that goes', async ({ page }) => {
    await open(page, 'columns');
    await cell(page, 'texts', 'duration').dblclick();
    await page.keyboard.type('half a day');
    await page.evaluate(() => window.page.gantt.apply({ deletedTasks: ['texts'] }));
    await expect(toast(page)).toHaveText('“Texts” is no longer shown, and “half a day” wasn’t saved.');
    await expect(row(page, 'texts')).toHaveCount(0);
    await expect(page.locator('os-gantt .b-editing')).toHaveCount(0);
    expect(await events(page)).toEqual([]);
  });

  test('hears the keys that are pressed while rows change, and an editor that opens then is whole', async ({
    page,
  }) => {
    test.setTimeout(60_000); // twenty editors opened and closed, each until the rows stand still
    await open(page, 'columns');
    // Others add a row; as soon as the editor is closed for it, the keys come.
    const keysMeanwhile = (keys: string[]) =>
      page.evaluate(async (pressed) => {
        const { gantt, plan } = window.page;
        const root = gantt.shadowRoot;
        const chart = root?.querySelector('.b-gantt');
        const id = `added-${Math.random()}`;
        gantt.apply({ tasks: [{ ...plan.tasks[0], id, name: 'Added', position: -1 } as (typeof plan.tasks)[0]] });
        for (let i = 0; i < 500 && root?.activeElement?.closest('.b-editor'); i++) await null;
        const away = !root?.activeElement?.closest('.b-editor');
        for (const key of pressed) {
          chart?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        }
        return away;
      }, keys);
    const editor = page.locator('os-gantt .b-editor:not(.b-hidden) input');

    await cell(page, 'texts', 'name').dblclick();
    await page.keyboard.type('A');
    expect(await keysMeanwhile(['b', 'c'])).toBe(true);
    await expect(editor).toHaveValue('Abc');
    expect(await keysMeanwhile(['Backspace', 'x', 'Backspace', 'c', 'd', 'Enter', 'x'])).toBe(true);
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'name', value: 'Abcd' });
    // What was pressed after Enter begins anew, in the same cell.
    await expect(editor).toHaveValue('x');
    await page.keyboard.press('Escape'); // brings the value back
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
    await still(page);
    await cell(page, 'texts', 'name').dblclick();
    await still(page);
    expect(await keysMeanwhile(['Escape'])).toBe(true);
    await expect(editor).toHaveCount(0);
    expect((await events(page)).length).toBe(1);

    // Tab closes one editor and opens the next, in steps of its own: rows that change between them.
    for (let steps = 0; steps < 40; steps += 2) {
      await cell(page, 'texts', 'name').dblclick();
      await page.evaluate(async (wait) => {
        const { gantt, plan } = window.page;
        const input = gantt.shadowRoot?.activeElement;
        input?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true }),
        );
        for (let i = 0; i < wait; i++) await null;
        const added = { ...plan.tasks[0], id: 'step', name: 'Step', position: wait % 4 ? -5 : 50 };
        gantt.apply({ tasks: [added as (typeof plan.tasks)[0]] });
      }, steps);
      await expect(cell(page, 'texts', 'start').locator('.b-editor:not(.b-hidden) input')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('os-gantt .b-editing'), `after ${steps} steps`).toHaveCount(0);
      for (const id of ['design', 'screens', 'texts', 'live']) {
        await expect(cell(page, id, 'name').locator('.b-tree-cell-value'), `after ${steps} steps`).not.toBeEmpty();
      }
      await page.evaluate(() => window.page.gantt.apply({ deletedTasks: ['step'] }));
      await still(page);
    }
  });

  test('can still be typed into after a change that could not be shown', async ({ page }) => {
    await open(page, 'columns');
    await cell(page, 'texts', 'name').dblclick();
    await page.keyboard.type('Typed');
    await page.evaluate(() => {
      const { gantt, plan } = window.page;
      const broken = { ...plan.tasks[0], id: 'broken', position: -1 } as (typeof plan.tasks)[0];
      Object.defineProperty(broken, 'milestone', {
        get: () => {
          throw new Error('a broken task');
        },
      });
      gantt.apply({ tasks: [broken] });
    });
    await expect.poll(() => faults.length).toBeGreaterThan(0);
    await still(page);
    await page.keyboard.type(' on');
    await expect(page.locator('os-gantt .b-editor input')).toHaveValue('Typed on');
    // The row that can't be built can't be set anew either: the chart stays as it was, and the typing with it.
    expect(faults.filter((fault) => !/could not show a change|set anew/.test(fault))).toEqual([]);
    faults.length = 0;
  });

  /** The rows Bryntum has, as `task<group`, whatever their order; without the last row, "Add a task". */
  const rows = (page: Page) =>
    page.evaluate(() =>
      window.page
        .bryntum()
        .taskStore.allRecords.flatMap(({ id, parent }) => {
          const group = parent?.isRoot ? null : parent?.id;
          return id === 'osg-add-a-task' || parent === undefined || parent === null ? [] : [`${id}<${group}`];
        })
        .sort(),
    );
  const planned = (page: Page) =>
    page.evaluate(() => window.page.plan.tasks.map(({ id, parentId }) => `${id}<${parentId}`).sort());
  const setAnew = () => faults.filter((fault) => fault.includes('set anew'));

  test('asks nothing about a row the plan hasn’t, and sets the rows anew when they aren’t its', async ({ page }) => {
    await open(page, 'columns');
    await row(page, 'design').locator('.b-tree-expander').click();
    await still(page);
    // Made wrong on purpose: a row of nobody, one gone, and one in another group.
    await page.evaluate(() => {
      const { taskStore } = window.page.bryntum();
      const dates = { startDate: new Date(2027, 2, 2), endDate: new Date(2027, 2, 8), manuallyScheduled: true };
      taskStore.rootNode.insertChild({ id: 'ghost', name: 'Ghost', ...dates }, taskStore.getById('live'));
      taskStore.getById('idea')?.remove();
      taskStore.rootNode.appendChild(taskStore.getById('texts'));
    });
    await still(page);
    await over(page, 'tests');
    const knob = await box(bar(page, 'tests').locator('.b-sch-terminal-end'));
    const onto = await box(bar(page, 'ghost'));
    await pull(page, [knob.x + knob.width / 2, knob.middle], [onto.x + 10, onto.middle]);
    await still(page);
    expect(await events(page)).toEqual([]);

    await page.evaluate(() => {
      const { gantt, plan } = window.page;
      gantt.apply({ tasks: plan.tasks.filter(({ id }) => id === 'open') });
    });
    await expect.poll(() => rows(page)).toEqual(await planned(page));
    await expect(bar(page, 'ghost')).toHaveCount(0);
    await expect(row(page, 'ghost')).toHaveCount(0);
    await expect(row(page, 'concept')).toHaveCount(0); // still folded
    await expect(bar(page, 'texts')).toBeVisible();
    expect(setAnew()).toHaveLength(1);
    expect(faults).toHaveLength(1);
    faults.length = 0;
  });

  test('shows the plan all the same after a step of a change failed', async ({ page }) => {
    await open(page, 'columns');
    await page.evaluate(() => {
      const { taskStore } = window.page.bryntum();
      const { remove } = taskStore;
      taskStore.remove = () => {
        taskStore.remove = remove;
        throw new Error('a step that fails');
      };
      const { gantt, plan } = window.page;
      plan.tasks = plan.tasks.filter(({ id }) => id !== 'texts');
      plan.links = plan.links.filter(({ source, target }) => source !== 'texts' && target !== 'texts');
      gantt.apply({ deletedTasks: ['texts'] });
    });
    await expect.poll(() => setAnew().length).toBe(1);
    await expect.poll(() => rows(page)).toEqual(await planned(page));
    await expect(row(page, 'texts')).toHaveCount(0);
    expect(faults.filter((fault) => !/could not show a change|set anew/.test(fault))).toEqual([]);
    faults.length = 0;
  });

  test('goes on while the host still thinks about the cell before', async ({ page }) => {
    await open(page, 'columns');
    await page.evaluate(() => {
      window.page.delay = 400;
    });
    await cell(page, 'texts', 'name').click();
    for (const text of ['Copy', '19/02/2027']) {
      await page.keyboard.press('Enter');
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type(text);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Escape');
    }
    await cell(page, 'texts', 'cost').dblclick();
    await page.keyboard.type('125');
    await page.waitForTimeout(700); // both answers come while this is typed
    await page.keyboard.type('.5');
    await page.keyboard.press('Enter');
    await expect(live(page)).toHaveText('Copy: Cost changed');
    await expect(cell(page, 'texts', 'name')).toHaveText('Copy');
    await expect(cell(page, 'texts', 'start')).toHaveText('19 Feb 2027');
    await expect(cell(page, 'texts', 'cost')).toHaveText('125.5');
  });

  test('loses neither text nor focus when others change the plan', async ({ page }) => {
    await open(page);
    await cell(page, 'texts', 'name').dblclick();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Half');
    await page.evaluate(() => {
      const { gantt, plan } = window.page;
      const concept = plan.tasks.find((task) => task.id === 'concept');
      if (concept) gantt.apply({ tasks: [{ ...concept, name: 'Idea' }], deletedTasks: ['idea'] });
    });
    await expect(row(page, 'concept')).toContainText('Idea');
    await page.keyboard.type('way');
    await page.keyboard.press('Enter');
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'name', value: 'Halfway' });
  });

  test('moves a row by mouse: before, after and into another, and not below itself', async ({ page }) => {
    await open(page);
    const drag = async (id: string, to: string, down: number) => {
      const from = await box(cell(page, id, 'name'));
      const target = await box(row(page, to));
      await pull(page, [from.x + 90, from.middle], [from.x + 95, target.y + target.height * down]);
      await still(page);
    };
    await drag('texts', 'pages', 0.1);
    expect(await last(page)).toEqual({ name: 'move', id: 'texts', parentId: 'build', afterId: null });
    await expect(live(page)).toHaveText('Texts: now at place 1 of 5 in Build');
    await drag('texts', 'tests', 0.9);
    expect(await last(page)).toEqual({ name: 'move', id: 'texts', parentId: 'build', afterId: 'tests' });
    await drag('texts', 'design', 0.5);
    expect(await last(page)).toEqual({ name: 'move', id: 'texts', parentId: 'design', afterId: 'approved' });
    const rows = await page.locator('os-gantt .b-grid-sub-grid-locked .b-grid-row').evaluateAll((all) =>
      all
        .map((one) => ({ id: (one as HTMLElement).dataset.id, top: one.getBoundingClientRect().top }))
        .sort((a, b) => a.top - b.top)
        .map(({ id }) => id),
    );
    expect(rows.slice(0, 6)).toEqual(['design', 'concept', 'screens', 'approved', 'texts', 'build']);
    const asked = (await events(page)).length;
    await drag('design', 'concept', 0.5);
    expect((await events(page)).length).toBe(asked);
    const from = await box(cell(page, 'texts', 'name'));
    await pull(page, [from.x + 90, from.middle], [from.x + 90, from.middle + 120], false);
    await expect(page.locator('os-gantt .osg-drop')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('os-gantt .osg-drop')).toHaveCount(0);
    await page.mouse.up();
    expect((await events(page)).length).toBe(asked);
  });
});

test.describe('a fixed order of rows', () => {
  test('moves no row and takes no new one, while bars are dragged and cells typed into', async ({ page }) => {
    await open(page, 'fixed');
    await expect(row(page, 'osg-add-a-task')).toHaveCount(0);
    const from = await box(cell(page, 'texts', 'name'));
    const onto = await box(row(page, 'pages'));
    await pull(page, [from.x + 90, from.middle], [from.x + 95, onto.y + 4], false);
    await expect(page.locator('os-gantt .osg-drop')).toHaveCount(0);
    await page.mouse.up();
    await cell(page, 'texts', 'name').click();
    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
      await page.keyboard.press(`Alt+Shift+${key}`);
      await expect(live(page)).toHaveText(/^Rows can’t be moved here/);
    }
    const end = await box(row(page, 'live'));
    const { x } = await box(bar(page, 'screens'));
    await pull(page, [x, end.y + 80], [x + 90, end.y + 80], false);
    await expect(page.locator('os-gantt .osg-ghost')).toHaveCount(0);
    await page.mouse.up();
    await still(page);
    expect(await events(page)).toEqual([]);

    const at = await grab(page, 'texts');
    await pull(page, at, [at[0] + 3 * (await dayWidth(page)), at[1]]);
    await expect.poll(() => last(page)).toEqual({ name: 'place', id: 'texts', start: '2027-02-21' });
    await cell(page, 'texts', 'name').dblclick();
    await page.keyboard.type('Words');
    await page.keyboard.press('Enter');
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'name', value: 'Words' });
  });

  test('comes and goes with the last row, and keeps what is folded', async ({ page }) => {
    await open(page);
    await row(page, 'design').locator('.b-tree-expander').click();
    await expect(row(page, 'concept')).toHaveCount(0);
    const fix = (on: boolean) =>
      page.evaluate((to) => {
        window.page.gantt.fixedOrder = to;
      }, on);
    await fix(true);
    await expect(row(page, 'osg-add-a-task')).toHaveCount(0);
    expect(await page.evaluate(() => window.page.gantt.hasAttribute('fixed-order'))).toBe(true);
    await expect(row(page, 'design')).toBeVisible();
    await expect(row(page, 'concept')).toHaveCount(0);
    await fix(false);
    await expect(row(page, 'osg-add-a-task')).toBeVisible();
    await expect(row(page, 'concept')).toHaveCount(0);
  });

  test('comes and goes while somebody types, drags or looks elsewhere, in the same chart', async ({ page }) => {
    await open(page, 'columns&zoom=day');
    await page.evaluate(() => {
      (window as unknown as { first: unknown }).first = window.page.bryntum();
    });
    const same = () => page.evaluate(() => (window as unknown as { first: unknown }).first === window.page.bryntum());
    const fix = (on: boolean) =>
      page.evaluate((to) => {
        window.page.gantt.fixedOrder = to;
      }, on);
    const input = page.locator('os-gantt .b-cell-editor:not(.b-hidden) input');
    await page.evaluate(() => window.page.gantt.scrollToDate('2027-03-01'));
    await still(page);
    const { x } = await box(bar(page, 'tests'));
    await cell(page, 'texts', 'name').dblclick();
    await expect(input).toBeFocused();
    await page.keyboard.press('ArrowRight'); // behind what is there
    for (const [on, more] of [
      [true, ' and'],
      [false, ' more'],
    ] as const) {
      await page.keyboard.type(more.slice(0, 2));
      await fix(on);
      await page.keyboard.type(more.slice(2));
      await expect(row(page, 'osg-add-a-task')).toHaveCount(on ? 0 : 1);
      await expect(input).toBeFocused();
    }
    // With a filter, as a page sets it: fewer tasks in the same step.
    await page.evaluate(() => {
      const { gantt, plan } = window.page;
      gantt.fixedOrder = true;
      gantt.tasks = plan.tasks
        .filter(({ id }) => ['build', 'texts', 'tests'].includes(id))
        .map((task) => ({ ...task, dimmed: task.id === 'build' }));
    });
    await page.keyboard.type('!');
    await expect(row(page, 'design')).toHaveCount(0);
    await expect(row(page, 'osg-add-a-task')).toHaveCount(0);
    await expect(input).toHaveValue('Texts and more!');
    await page.keyboard.press('Enter');
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'name', value: 'Texts and more!' });
    await expect(cell(page, 'tests', 'name')).toBeFocused(); // Enter goes on to the row below, as ever
    expect(Math.abs((await box(bar(page, 'tests'))).x - x)).toBeLessThan(1);
    // From the last row the keyboard goes on to the one above it.
    await fix(false);
    await cell(page, 'osg-add-a-task', 'name').click();
    await fix(true);
    await expect(row(page, 'osg-add-a-task')).toHaveCount(0);
    await expect(cell(page, 'tests', 'name')).toBeFocused();
    // And a task that comes now is above the last row once that is back.
    await page.evaluate(() => {
      const { gantt, plan } = window.page;
      gantt.apply({ tasks: plan.tasks.filter(({ id }) => id === 'live') });
      gantt.fixedOrder = false;
    });
    await expect(row(page, 'osg-add-a-task')).toBeVisible();
    expect((await box(row(page, 'osg-add-a-task'))).y).toBeGreaterThan((await box(row(page, 'live'))).y);
    expect(await same()).toBe(true);
  });
});

test('a task shows the number its host gives it, whatever row it is in', async ({ page }) => {
  await open(page, 'columns&fixed');
  await page.evaluate(() => {
    const { gantt, plan } = window.page;
    const shown = plan.tasks.filter(({ id }) => ['build', 'texts', 'tests'].includes(id));
    gantt.tasks = shown.map((task) => ({
      ...task,
      parentId: null,
      ...(task.id === 'texts' && { number: '2.3' }),
      ...(task.id === 'tests' && { number: '' }),
    }));
  });
  await expect(cell(page, 'texts', 'number')).toHaveText('2.3');
  await expect(cell(page, 'tests', 'number')).toHaveText('');
  await expect(cell(page, 'build', 'number')).toHaveText('1'); // without one, by its row
});

test('a heading says its name over what is in it, and nothing else', async ({ page }) => {
  await open(page, 'columns&fixed');
  await page.evaluate(() => {
    const { gantt, plan } = window.page;
    const [first] = plan.tasks;
    if (!first) return;
    const empty = { start: null, end: null, duration: 0, progress: 0, editable: false, group: true, parentId: null };
    gantt.tasks = [
      { ...first, ...empty, id: 'heading:todo', name: 'To do (2)', heading: true, position: 0 },
      ...plan.tasks
        .filter(({ id }) => id === 'texts' || id === 'tests')
        .map((task, n) => ({ ...task, parentId: 'heading:todo', position: n + 1 })),
    ];
  });
  await expect(row(page, 'texts')).toBeVisible();
  await expect(row(page, 'heading:todo').locator('.b-grid-cell')).toHaveText(['', 'To do (2)', '', '', '', '', '']);
  await expect(bar(page, 'heading:todo')).toHaveCount(0);
  await cell(page, 'heading:todo', 'name').dblclick();
  await expect(row(page, 'texts')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(row(page, 'texts')).toBeVisible();
  await page.keyboard.press('Delete');
  await still(page);
  expect(await events(page)).toEqual([]);
});

test('a heading takes nothing, whatever its host says of it, and a key on it says why', async ({ page }) => {
  await open(page, 'columns&fixed');
  await page.evaluate(() => {
    const { gantt, plan } = window.page;
    const [first] = plan.tasks;
    if (!first) return;
    const heading = { ...first, parentId: null, heading: true, group: true, editable: true };
    gantt.tasks = [
      { ...heading, id: 'heading:todo', name: 'To do (2)', start: null, end: null, duration: 0, position: 0 },
      { ...heading, id: 'heading:done', name: 'Done (1)', position: 1 }, // with the dates of what is in it
      ...plan.tasks
        .filter(({ id }) => id === 'texts' || id === 'tests')
        .map((task, n) => ({ ...task, parentId: 'heading:todo', position: n + 2 })),
    ];
  });
  await expect(row(page, 'texts')).toBeVisible();
  const todo = cell(page, 'heading:todo', 'name');
  const said = { order: 'Rows can’t be moved here.', fixed: 'To do (2) can’t be changed here.' };
  for (const [keys, text] of [
    ['Alt+Shift+ArrowDown', said.order],
    ['Delete', said.fixed],
    ['x', said.fixed],
    ['Alt+ArrowRight', said.fixed],
    ['F2', said.fixed],
  ] as const) {
    await cell(page, 'texts', 'name').click();
    await page.keyboard.press('Alt+Shift+ArrowUp'); // says something else, of another row
    await expect(live(page), keys).toHaveText(new RegExp(`^${said.order}\\s?$`));
    await page.evaluate(() => {
      const says = window.page.gantt.shadowRoot?.querySelector('.osg-live');
      if (says) says.textContent = '';
    });
    await todo.click();
    await page.keyboard.press(keys);
    await expect(live(page), keys).toHaveText(text);
  }
  // Not with others selected either, and by no pointer: no dates drawn on it, no link, no bar moved.
  await page.mouse.move(0, 0);
  await cell(page, 'texts', 'name').click();
  await todo.click({ modifiers: ['ControlOrMeta'] });
  await cell(page, 'tests', 'name').click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('Shift+F10');
  await expect.poll(() => last(page)).toMatchObject({ name: 'menu', id: 'tests', ids: ['texts', 'tests'] });
  await page.evaluate(() => {
    window.page.events.length = 0;
  });
  await page.keyboard.press('Delete');
  await expect
    .poll(() => events(page))
    .toEqual([{ name: 'delete', ids: expect.not.arrayContaining(['heading:todo']) }]);
  // No menu is asked for on it.
  await page.evaluate(() => {
    window.page.events.length = 0;
  });
  await todo.click({ button: 'right' });
  await todo.click();
  await page.keyboard.press('Shift+F10');
  await still(page);
  expect(await events(page)).toEqual([]);
  const line = await box(todo);
  const axis = await box(page.locator('os-gantt .b-grid-sub-grid-normal').first());
  await pull(page, [axis.x + 200, line.middle], [axis.x + 320, line.middle]);
  await still(page);
  await expect(bar(page, 'heading:done')).toBeVisible();
  const [x, y] = await grab(page, 'heading:done');
  await pull(page, [x, y], [x + 90, y]);
  await still(page);
  await expect(bar(page, 'heading:done').locator('.osg-grip')).toHaveCount(0);
  expect(await events(page)).toEqual([]);
});

test('says which tasks have a row, and which the reader chose, from the top down', async ({ page }) => {
  await open(page);
  const says = () => page.evaluate(() => ({ rows: window.page.gantt.rows, selected: window.page.gantt.selected }));
  const all = await page.evaluate(() => window.page.plan.tasks.map(({ id }) => id));
  expect(await says()).toEqual({ rows: all, selected: [] });
  await cell(page, 'texts', 'name').click();
  await cell(page, 'concept', 'start').click({ modifiers: ['ControlOrMeta'] });
  expect((await says()).selected).toEqual(['concept', 'texts']);
  // What is in a folded group has no row.
  await row(page, 'build').locator('.b-tree-expander').click();
  await expect(row(page, 'texts')).toHaveCount(0);
  expect((await says()).rows).toEqual(['design', 'concept', 'screens', 'approved', 'build', 'held', 'live']);
  // The last row, where a new task is typed, is none.
  await cell(page, 'design', 'name').click();
  await cell(page, 'live', 'name').click({ modifiers: ['Shift'] });
  await page
    .locator('os-gantt .b-grid-sub-grid-locked .b-grid-row')
    .last()
    .click({ modifiers: ['ControlOrMeta'] });
  expect((await says()).selected).toEqual(['design', 'concept', 'screens', 'approved', 'build', 'held', 'live']);
});

test('a group its host opens is open for so long, and then as the reader had left it', async ({ page }) => {
  await open(page, 'columns&fixed');
  await row(page, 'design').locator('.b-tree-expander').click();
  await expect(row(page, 'concept')).toHaveCount(0);
  const show = (only: string[] | null) =>
    page.evaluate((ids) => {
      const { gantt, plan } = window.page;
      gantt.tasks = plan.tasks
        .filter(({ id }) => !ids || ids.includes(id))
        .map((task) => ({ ...task, ...(ids && task.group && { unfolded: true }) }));
    }, only);
  await show(['design', 'concept']);
  await expect(row(page, 'concept')).toBeVisible();
  // The reader may fold it all the same, and another change leaves it so.
  await row(page, 'design').locator('.b-tree-expander').click();
  await expect(row(page, 'concept')).toHaveCount(0);
  await show(['design', 'concept', 'build']);
  await expect(row(page, 'build')).toBeVisible();
  await expect(row(page, 'concept')).toHaveCount(0);
  await show(['build', 'texts']); // gone for a while
  await show(null);
  await expect(row(page, 'design')).toBeVisible();
  await expect(row(page, 'concept')).toHaveCount(0);
  await expect(row(page, 'texts')).toBeVisible();
});

test('a filter of a large plan comes and goes at once, and what the reader sees stays', async ({ page }) => {
  await open(page, 'plan=big&columns&fixed&zoom=month');
  const rows = () => page.evaluate(() => window.page.bryntum().taskStore.allRecords.length);
  const all = await rows();
  await row(page, 'g0').locator('.b-tree-expander').click();
  await page.locator('os-gantt .b-grid-body-container').evaluate((element) => {
    element.scrollTop = 90;
  });
  const show = (only: boolean) =>
    page.evaluate(async (few) => {
      const { gantt, plan } = window.page;
      const at = performance.now();
      gantt.tasks = plan.tasks.filter(({ id, group }) => !few || group || id.endsWith('7'));
      gantt.links = plan.links;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return performance.now() - at;
    }, only);
  await show(true);
  await expect.poll(rows).toBeLessThan(all - 500);
  await show(false);
  await expect.poll(rows).toBe(all);
  await still(page);
  await expect(row(page, 'g0')).toBeVisible();
  await expect(row(page, 'g5')).toHaveCount(0); // still folded
  const top = await page.locator('os-gantt .b-grid-body-container').evaluate((element) => element.scrollTop);
  expect(top).toBe(90);
  // Not one after the other, which for 5,000 takes eleven seconds.
  await row(page, 'g0').locator('.b-tree-expander').click();
  await expect(row(page, 'g5')).toBeVisible();
  await page.evaluate(() => {
    const { gantt, plan } = window.page;
    gantt.tasks = plan.tasks.filter(({ id }) => id === 'g1');
  });
  await expect.poll(rows).toBe(1);
  await still(page);
  await page.evaluate(() => {
    const { gantt, plan, bryntum } = window.page;
    Object.assign(window, { added: 0 });
    bryntum().taskStore.on('add', () => {
      (window as unknown as { added: number }).added++;
    });
    gantt.tasks = plan.tasks;
  });
  await expect.poll(rows).toBe(all);
  await still(page);
  await page.evaluate(() => window.page.gantt.focusTask('g1')); // which waits until all is drawn
  await expect(bar(page, 'g1')).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { added: number }).added)).toBeLessThan(5);
});

test('a row of a large plan goes under another heading at once, or far within its own', async ({
  page,
  browserName,
}) => {
  await open(page, 'plan=big&columns=2&fixed');
  // As a page groups 4,900 tasks by what is done of them.
  await page.evaluate(() => {
    const { gantt, plan } = window.page;
    const [first] = plan.tasks;
    const model = plan.tasks.find(({ id }) => id === 't1');
    if (!first || !model) return;
    const headings = ['todo', 'doing', 'done'];
    const rows = (under: (n: number) => number, order: (n: number) => number) => [
      ...headings.map((id, n) => {
        const none = { start: null, end: null, duration: 0, progress: 0, editable: false, parentId: null };
        return { ...first, ...none, id: `heading:${id}`, name: id, heading: true, group: true, position: n };
      }),
      ...Array.from({ length: 4900 }, (_, n) => n)
        .sort((a, b) => order(a) - order(b))
        .map((n, position) => {
          const parentId = `heading:${headings[under(n)]}`;
          return { ...model, id: `r${n}`, name: `Row ${n}`, parentId, position: position + 3 };
        }),
    ];
    const now = rows(
      (n) => n % 3,
      (n) => n,
    );
    Object.assign(window, { rows, now, put: 0 });
    window.page.bryntum().taskStore.on('add', () => {
      (window as unknown as { put: number }).put += 1;
    });
    gantt.links = [];
    gantt.tasks = now;
  });
  await expect(row(page, 'r0')).toBeVisible();
  await still(page);
  /** How long the page stands still while row `n` goes to another heading, or to another place under its own. */
  const go = (n: number, under: number, place: number) =>
    page.evaluate(
      async ([moved, heading, at]) => {
        const { gantt } = window.page;
        type Order = (n: number) => number;
        type Tasks = typeof gantt.tasks;
        const own = window as unknown as { now: Tasks; rows: (under: Order, order: Order) => Tasks };
        const next = own.rows(
          (one) => (one === moved ? heading : one % 3) as number,
          (one) => (one === moved ? at : one) as number,
        );
        const before = new Map(own.now.map((task) => [task.id, JSON.stringify(task)]));
        const tasks = next.filter((task) => before.get(task.id) !== JSON.stringify(task));
        own.now = next;
        let longest = 0;
        let last = performance.now();
        let on = true;
        const beat = () => {
          longest = Math.max(longest, performance.now() - last);
          last = performance.now();
          if (on) setTimeout(beat, 0);
        };
        beat();
        gantt.apply({ tasks });
        for (let n = 0; n < 8; n++) await new Promise((resolve) => requestAnimationFrame(resolve));
        on = false;
        return longest;
      },
      [n, under, place],
    );
  const placeOf = (id: string) =>
    page.evaluate((of) => {
      const { taskStore } = window.page.bryntum();
      const found = taskStore.getById(of);
      const siblings = (found?.parent as unknown as { children: { id: string }[] } | undefined)?.children ?? [];
      const at = siblings.findIndex((one) => one.id === of);
      return [found?.parent?.id, siblings[at - 1]?.id, siblings[at + 1]?.id];
    }, id);
  await cell(page, 'r3', 'name').click();
  const times: Record<string, number[]> = {};
  const goes = async (what: string, ...to: Parameters<typeof go>) => {
    times[what] = [...(times[what] ?? []), await go(...to)];
  };
  const before = await page.evaluate(() => (window as unknown as { put: number }).put);
  for (let round = 0; round < 2; round++) {
    await goes('the first one, to another heading', 0, 1, 0);
    expect(await placeOf('r0')).toEqual(['heading:doing', undefined, 'r1']);
    await goes('back', 0, 0, 0);
    expect(await placeOf('r0')).toEqual(['heading:todo', undefined, 'r3']);
    await goes('the first one, to the end of its own', 0, 0, 9999);
    expect(await placeOf('r0')).toEqual(['heading:todo', 'r4899', undefined]);
    await goes('back to the beginning', 0, 0, 0);
    expect(await placeOf('r0')).toEqual(['heading:todo', undefined, 'r3']);
    await goes('the last one, to the beginning of another', 4899, 2, -1);
    expect(await placeOf('r4899')).toEqual(['heading:done', undefined, 'r2']);
    await go(0, 0, 0); // and that one back
  }
  // Nothing but the row that goes is put anywhere, and the page hardly stands still for it.
  const put = await page.evaluate(() => (window as unknown as { put: number }).put);
  expect(put - before).toBeLessThan(30);
  if (browserName === 'chromium') {
    for (const [what, tries] of Object.entries(times)) expect(Math.min(...tries), what).toBeLessThan(200);
  }
  await expect(cell(page, 'r3', 'name')).toBeFocused();

  // What is open in a row goes with it, and what is folded or selected stays so.
  const editor = page.locator('os-gantt .b-editor:not(.b-hidden) input');
  const state = () =>
    page.evaluate(() => {
      const gantt = window.page.bryntum();
      const open = ['todo', 'doing', 'done'].map((id) => gantt.taskStore.getById(`heading:${id}`));
      return [open.map((one) => one?.isExpanded(gantt.taskStore)), gantt.selectedRecords.map(({ id }) => id)];
    });
  await page.evaluate(() => void window.page.bryntum().collapse('heading:done'));
  await cell(page, 'r3', 'name').dblclick();
  await expect(editor).toBeFocused();
  await page.keyboard.type('Row 3!');
  await go(3, 1, 0);
  expect(await placeOf('r3')).toEqual(['heading:doing', undefined, 'r1']);
  await expect(editor).toHaveValue('Row 3!');
  await expect(editor).toBeFocused();
  expect(await state()).toEqual([[true, true, false], ['r3']]);
  await page.keyboard.press('Escape'); // puts the old text back
  await page.keyboard.press('Escape');
  await expect(cell(page, 'r3', 'name')).toBeFocused();
  await go(3, 0, 3);
  expect(await placeOf('r3')).toEqual(['heading:todo', 'r0', 'r6']);
  await expect(cell(page, 'r3', 'name')).toBeFocused();
  expect(await state()).toEqual([[true, true, false], ['r3']]);
});

test('calls a task what its host does', async ({ page }) => {
  await open(page, 'columns');
  const name = cell(page, 'osg-add-a-task', 'name');
  await expect(name).toHaveText('Add a task');
  const call = (words: { task: string; tasks: string } | undefined) =>
    page.evaluate((to) => {
      window.page.gantt.words = to;
    }, words);
  await call({ task: 'step', tasks: 'steps' });
  await expect(name).toHaveText('Add step');
  await name.click();
  await page.keyboard.type('Sand');
  await page.keyboard.press('Enter');
  await expect(live(page)).toHaveText('Step added');
  await cell(page, 'texts', 'name').click();
  await cell(page, 'tests', 'name').click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('Delete');
  await expect(live(page)).toHaveText('2 steps deleted');
  await page.evaluate(() => {
    window.page.gantt.locale = 'de';
  });
  await call({ task: 'schritt', tasks: 'Schritte' });
  await expect(name).toHaveText('Schritt hinzufügen');
  await call(undefined);
  await expect(name).toHaveText('Aufgabe hinzufügen');
});

test('tells its host how wide a column was pulled, and takes a width in the same chart', async ({ page }) => {
  await open(page, 'columns');
  await page.evaluate(() => {
    (window as unknown as { first: unknown }).first = window.page.bryntum();
  });
  const head = (key: string) => page.locator(`os-gantt .b-grid-header[data-column-id="osg-${key}"]`).first();
  const before = await box(head('start'));
  await pull(page, [before.right - 2, before.middle], [before.right + 38, before.middle]);
  await expect.poll(() => last(page)).toMatchObject({ name: 'resize', key: 'start' });
  const { width } = (await last(page)) as { width: number };
  expect(Math.abs(width - (before.width + 40))).toBeLessThan(3);
  expect(Math.abs((await box(head('start'))).width - width)).toBeLessThan(1);
  // The host hands it over with the columns: the chart stays the one it is, and nothing typed is lost.
  await cell(page, 'texts', 'name').dblclick();
  const input = page.locator('os-gantt .b-cell-editor:not(.b-hidden) input');
  await expect(input).toBeFocused();
  const wide = (key: string, to: number | undefined) =>
    page.evaluate(
      ([of, px]) => {
        const { gantt } = window.page;
        gantt.columns = gantt.columns?.map((column) =>
          column.key === of ? { ...column, ...(px ? { width: px } : { width: undefined }) } : column,
        );
      },
      [key, to] as const,
    );
  await wide('start', 210);
  await expect.poll(async () => Math.round((await box(head('start'))).width)).toBe(210);
  await wide('start', undefined);
  await expect.poll(async () => Math.round((await box(head('start'))).width)).toBe(Math.round(before.width));
  await expect(input).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { first: unknown }).first === window.page.bryntum())).toBe(
    true,
  );
});

test('a cell its task has locked is read, and not typed into', async ({ page }) => {
  await open(page, 'columns');
  // A group's total, in the same column in which its tasks have what it is the total of.
  const lock = (id: string) =>
    page.evaluate((of) => {
      const { gantt, plan } = window.page;
      const tasks = plan.tasks.filter((task) => task.id === of);
      gantt.apply({ tasks: tasks.map((task) => ({ ...task, cells: { cost: '9800.5' }, locked: ['cost'] })) });
    }, id);
  await lock('build');
  const input = page.locator('os-gantt .b-cell-editor:not(.b-hidden) input');
  const total = cell(page, 'build', 'cost');
  await expect(total).toHaveText('9,800.5');
  const opened = { name: 'open', id: 'build' };
  await total.dblclick(); // opens the task, as on any cell that takes nothing
  await still(page);
  await expect(input).toHaveCount(0);
  expect(await events(page)).toEqual([opened]);
  for (const key of ['7', 'F2']) {
    await cell(page, 'build', 'name').click();
    await total.click();
    await page.keyboard.press(key);
    await still(page);
    await expect(input, key).toHaveCount(0);
    await expect(live(page), key).toHaveText(/^Build can’t be changed here\.\s?$/);
  }
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/plain', '12');
    window.page.gantt.shadowRoot?.activeElement?.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, composed: true, cancelable: true }),
    );
  });
  await still(page);
  await expect(input).toHaveCount(0);
  await expect(total).toHaveText('9,800.5');
  await page.keyboard.press('Enter');
  await expect.poll(() => events(page)).toEqual([opened, opened]);
  // Tab goes past it: from the group's name to the next cell that takes something.
  await cell(page, 'build', 'owner').click();
  await page.keyboard.press('F2');
  await expect(input).toBeVisible();
  await page.keyboard.press('Tab');
  await still(page);
  await expect(cell(page, 'build', 'cost').locator('input')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(input).toHaveCount(0);

  // The same column on a task that locks nothing.
  const cost = cell(page, 'texts', 'cost');
  await cost.dblclick();
  await expect(input).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
  await cost.click();
  await page.keyboard.press('F2');
  await expect(input).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
  await cost.click();
  await page.keyboard.type('12');
  await page.keyboard.press('Enter');
  await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'cost', value: 12 });
  // Its other cells aren't locked, and one that becomes so while rows change is typed into no further.
  await expect(live(page)).toHaveText('Texts: Cost changed'); // the answer is there
  await expect(cost).toHaveText('12');
  await cost.dblclick();
  await expect(input).toBeFocused();
  await page.keyboard.type('5');
  const asked = (await events(page)).length;
  await page.evaluate(() => {
    const { gantt, plan } = window.page;
    const [texts, live] = ['texts', 'live'].map((id) => plan.tasks.find((task) => task.id === id));
    if (!texts || !live) throw new Error('no such task');
    gantt.apply({
      tasks: [
        { ...texts, group: true, cells: { cost: '40' }, locked: ['cost'] },
        { ...live, id: 'part', parentId: 'texts', name: 'Part', cells: { cost: '40' } },
      ],
    });
  });
  await expect(row(page, 'part')).toBeVisible();
  await still(page);
  await expect(input).toHaveCount(0);
  await expect(cost).toHaveText('40');
  await expect(toast(page)).toHaveText('“5” wasn’t saved: this can’t be changed any more.');
  await page.keyboard.press('Backspace'); // it was meant for the “5”, and deletes no task
  expect((await events(page)).length).toBe(asked);
  await cell(page, 'texts', 'name').dblclick();
  await expect(input).toBeVisible();
  await page.keyboard.press('Escape');
});

for (const how of ['the cell', 'the whole task']) {
  test(`what is typed while ${how} is being locked is not sent, and the reader hears why`, async ({ page }) => {
    await open(page, 'columns');
    const cost = cell(page, 'texts', 'cost');
    const was = await cost.innerText();
    await cost.dblclick();
    const input = page.locator('os-gantt .b-cell-editor:not(.b-hidden) input');
    await input.fill('77');
    await page.evaluate((whole) => {
      const { gantt, plan } = window.page;
      const tasks = plan.tasks.filter(({ id }) => id === 'texts');
      gantt.apply({
        tasks: tasks.map((task) => ({ ...task, ...(whole ? { editable: false } : { locked: ['cost'] }) })),
      });
    }, how === 'the whole task');
    await still(page);
    await expect(input).toHaveValue('77'); // the rows stay, and so does the editor
    await page.keyboard.press('Enter');
    await expect(toast(page)).toHaveText('“77” wasn’t saved: this can’t be changed any more.');
    await expect(input).toHaveCount(0);
    await expect(cost).toHaveText(was);
    expect((await events(page)).filter(({ name }) => name === 'edit')).toEqual([]);
  });
}

test('a row that is there for what is below it is greyed, and opens as any other', async ({ page }) => {
  await open(page);
  const dim = (on: boolean) =>
    page.evaluate((dimmed) => {
      const { gantt, plan } = window.page;
      gantt.apply({ tasks: plan.tasks.filter(({ id }) => id === 'build').map((task) => ({ ...task, dimmed })) });
    }, on);
  const look = () =>
    Promise.all(
      ['name', 'start'].map((key) =>
        cell(page, 'build', key)
          .locator('.osg-cell')
          .evaluate((element) => [getComputedStyle(element).color, getComputedStyle(element).fontWeight]),
      ),
    );
  const ground = () =>
    bar(page, 'build')
      .locator('.b-gantt-task')
      .evaluate((element) => getComputedStyle(element).borderTopColor);
  const [before, color] = [await look(), await ground()];
  await dim(true);
  await expect(bar(page, 'build')).toHaveClass(/osg-dimmed/);
  const dimmed = await look();
  for (const at of [0, 1]) {
    expect(dimmed[at]?.[0]).not.toBe(before[at]?.[0]);
    expect(Number(dimmed[at]?.[1])).toBeLessThan(Number(before[at]?.[1])); // not by its color alone
  }
  expect(await ground()).not.toBe(color);
  await bar(page, 'build').dblclick();
  await expect.poll(() => last(page)).toEqual({ name: 'open', id: 'build' });
  await bar(page, 'build').focus();
  await page.keyboard.press('Enter');
  expect((await events(page)).filter(({ name }) => name === 'open')).toHaveLength(2);
  await dim(false);
  await expect(bar(page, 'build')).not.toHaveClass(/osg-dimmed/);
  expect(await look()).toEqual(before);
});

test.describe('by keyboard alone', () => {
  test('a task moves by a day, and several steps in a row are asked for together', async ({ page }) => {
    await open(page);
    await page.evaluate(() => window.page.gantt.focusTask('texts'));
    await expect(bar(page, 'texts')).toBeFocused();
    for (let i = 0; i < 3; i++) await page.keyboard.press('Alt+ArrowRight');
    await expect(live(page)).toHaveText(span('Texts: 21–27 Feb 2027'));
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(live(page)).toHaveText(span('Texts: 20–26 Feb 2027'));
    await expect(bar(page, 'texts')).toBeFocused();
    await page.keyboard.press('Enter');
    expect(await last(page)).toEqual({ name: 'open', id: 'texts' });
  });

  test('a row goes in, out, up and down, and the focus goes with it', async ({ page }) => {
    await open(page);
    await cell(page, 'texts', 'name').click();
    const steps = [
      ['ArrowUp', { parentId: 'build', afterId: null }],
      ['ArrowDown', { parentId: 'build', afterId: 'pages' }],
      ['ArrowRight', { parentId: 'pages', afterId: null }],
      ['ArrowLeft', { parentId: 'build', afterId: 'pages' }],
    ] as const;
    for (const [key, to] of steps) {
      const asked = (await events(page)).length;
      await page.keyboard.press(`Alt+Shift+${key}`);
      await expect.poll(async () => (await events(page)).length).toBe(asked + 1);
      expect(await last(page)).toEqual({ name: 'move', id: 'texts', ...to });
      await expect(live(page)).toHaveText(/^Texts: now at place/);
      await still(page);
      await expect(cell(page, 'texts', 'name')).toBeFocused();
    }
    await cell(page, 'design', 'name').click();
    await page.keyboard.press('Alt+Shift+ArrowUp');
    await expect(live(page)).toHaveText('Design can’t go any further that way.');
  });

  test('Space folds a group from any of its cells and its bar, and focusTask opens it again', async ({ page }) => {
    for (const query of ['columns', 'columns&readonly']) {
      await open(page, query);
      const group = row(page, 'design');
      const places = [
        () => cell(page, 'design', 'name').click({ position: { x: 90, y: 10 } }),
        () => cell(page, 'design', 'start').click(),
        () => page.evaluate(() => window.page.gantt.focusTask('design')),
      ];
      for (const go of places) {
        await go();
        await still(page);
        await page.keyboard.press('Space');
        await expect(group).toHaveAttribute('aria-expanded', 'false');
        await expect(row(page, 'concept')).toHaveCount(0);
        await page.keyboard.press('Space');
        await expect(group).toHaveAttribute('aria-expanded', 'true');
        await expect(row(page, 'concept')).toBeVisible();
      }
      await page.keyboard.press('Space');
      await expect(row(page, 'concept')).toHaveCount(0);
      await page.evaluate(() => window.page.gantt.focusTask('concept'));
      await expect(bar(page, 'concept')).toBeFocused();
      expect(await events(page)).toEqual([]);
    }
  });

  test('Escape leaves every editor, and nothing was asked', async ({ page }) => {
    await open(page, 'columns');
    const editor = page.locator('os-gantt .b-editor:not(.b-hidden) input');
    for (const [key, text, times] of [
      ['name', 'Abc', 2], // the first puts the old text back
      ['start', '01/02/2027', 2],
      ['duration', '9', 2],
      ['owner', '', 1],
      ['owner', 'ArrowDown', 2], // the first closes its list
    ] as const) {
      await cell(page, 'texts', key).dblclick();
      await expect(editor).toBeVisible();
      if (text === 'ArrowDown') {
        await page.keyboard.press(text);
        await expect(page.locator('os-gantt .b-combo-picker')).toBeVisible();
      } else if (text) {
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type(text);
      }
      for (let i = 0; i < times; i++) await page.keyboard.press('Escape');
      await expect(editor, `${key} ${text}`).toHaveCount(0);
      await expect(cell(page, 'texts', key), 'the focus is back on the cell').toBeFocused();
    }
    expect(await events(page)).toEqual([]);
  });

  test('types a milestone’s day as its cell says it, and asks for the moment', async ({ page }) => {
    await open(page, 'columns');
    await expect(cell(page, 'approved', 'start')).toHaveText('15 Feb 2027');
    await cell(page, 'approved', 'start').dblclick();
    const input = page.locator('os-gantt .b-cell-editor:not(.b-hidden) input');
    await expect(input).toHaveValue('15/02/2027');
    await input.fill('18/02/2027');
    await page.keyboard.press('Enter');
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'approved', key: 'start', value: '2027-02-19' });
    await page.keyboard.press('Escape');
    await expect(cell(page, 'approved', 'start')).toHaveText('18 Feb 2027');
  });

  test('says a dragged milestone’s day as its cell does, at whichever end of the day it stands', async ({ page }) => {
    await open(page, 'columns');
    for (const milestoneAt of ['end', 'start'] as const) {
      await page.evaluate((at) => {
        const { gantt, plan } = window.page;
        const task = plan.tasks.find((one) => one.id === 'approved');
        if (task) gantt.apply({ tasks: [Object.assign(task, { milestoneAt: at })] });
      }, milestoneAt);
      await still(page);
      const from = await grab(page, 'approved');
      await pull(page, from, [from[0] + 2 * (await dayWidth(page)), from[1]], false);
      const tip = page.locator('os-gantt .b-tooltip:not(.b-hidden)').first();
      await expect(tip).toContainText('Feb');
      const said = (await tip.innerText()).trim();
      await page.mouse.up();
      await expect(cell(page, 'approved', 'start')).toHaveText(said);
      await still(page);
    }
  });

  test('deletes nothing when the key is pressed on a task that stays', async ({ page }) => {
    await open(page);
    await cell(page, 'texts', 'name').click();
    await cell(page, 'held', 'name').click({ modifiers: ['ControlOrMeta'] });
    await page.keyboard.press('Delete');
    await expect(live(page)).toHaveText('Held by others can’t be changed here.');
    expect(await events(page)).toEqual([]);
  });

  test('says no deletion as the reader’s own long after the host let it be', async ({ page }) => {
    await page.clock.install();
    await open(page);
    await page.evaluate(() => window.addEventListener('os-gantt-delete', (event) => event.stopPropagation(), true));
    await cell(page, 'texts', 'name').click();
    await page.keyboard.press('Delete');
    await page.clock.fastForward(31_000);
    await page.evaluate(() => window.page.gantt.apply({ deletedTasks: ['texts'] }));
    await expect(row(page, 'texts')).toHaveCount(0);
    await still(page);
    await expect(live(page)).not.toHaveText('Texts deleted');
  });

  test('typing on a chosen cell writes into it, one new task after the other', async ({ page }) => {
    await open(page, 'columns');
    const input = page.locator('os-gantt .b-cell-editor:not(.b-hidden) input');
    await cell(page, 'texts', 'name').click();
    await page.keyboard.type('Words');
    await expect(input).toHaveValue('Words');
    await page.keyboard.press('Enter');
    await expect(row(page, 'texts')).toContainText('Words');
    await cell(page, 'texts', 'duration').click();
    await page.keyboard.type('12');
    await expect(input).toHaveValue('12');
    await page.keyboard.press('Escape');
    await cell(page, 'osg-add-a-task', 'name').click();
    for (const name of ['Paint', 'Clean', 'Hand over']) {
      await page.keyboard.type(name, { delay: 30 }); // without waiting for the one before
      await page.keyboard.press('Enter');
    }
    const added = (name: string) => page.locator('os-gantt .b-grid-row', { hasText: name });
    for (const name of ['Paint', 'Clean', 'Hand over']) await expect(added(name)).toBeVisible();
    await expect(cell(page, 'osg-add-a-task', 'name')).toBeFocused();
    await cell(page, 'held', 'name').click();
    await still(page); // the last one's "Task added" has been said
    await page.keyboard.type('x');
    await expect(input).toHaveCount(0);
    await expect(live(page)).toHaveText('Held by others can’t be changed here.');
  });

  for (const way of [
    'by a press on a row',
    'by a press beside the chart',
    'with an arrow',
    'with Tab, out of the page',
    'led by the page',
  ] as const) {
    test(`whoever goes elsewhere while a change is drawn stays there: ${way}`, async ({ page }) => {
      await open(page, 'columns');
      await page.evaluate(() => {
        const field = document.createElement('input');
        field.id = 'outside';
        document.body.prepend(field);
      });
      for (let steps = 0; steps < 12; steps++) {
        await cell(page, 'texts', 'name').click();
        await expect(cell(page, 'texts', 'name')).toBeFocused();
        // So many steps after the change began: by hand it would hardly ever be there in time.
        await page.evaluate(
          async ([how, after]) => {
            const { gantt, plan } = window.page;
            const root = gantt.shadowRoot;
            const shown = root?.querySelector('.b-grid-row[data-id="new"]');
            const [task] = plan.tasks;
            if (!task) throw new Error('no task');
            const first = { ...task, id: 'new', name: 'New', parentId: null, group: false, position: -1 };
            gantt.apply(shown ? { deletedTasks: ['new'] } : { tasks: [first] });
            for (let n = 0; n < after; n++) await new Promise((resolve) => setTimeout(resolve, 0));
            const sent = { bubbles: true, composed: true, cancelable: true };
            if (how === 'with an arrow') {
              root?.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { ...sent, key: 'ArrowDown' }));
              return;
            }
            if (how === 'with Tab, out of the page') {
              // Beside the grid: Bryntum would let nothing in it be focused, but for a single frame.
              gantt.dispatchEvent(new KeyboardEvent('keydown', { ...sent, key: 'Tab' }));
              (root?.activeElement as HTMLElement | null)?.blur(); // as where nothing else in the page takes the focus
              return;
            }
            const row = how === 'by a press on a row' && '[data-id="held"] [data-column="osg-name"]';
            const to = (row ? root : document)?.querySelector<HTMLElement>(row || '#outside');
            const press = { ...sent, pointerType: 'mouse' };
            if (how !== 'led by the page') to?.dispatchEvent(new PointerEvent('pointerdown', press));
            to?.focus();
            if (how !== 'led by the page') to?.dispatchEvent(new PointerEvent('pointerup', press));
          },
          [way, steps] as const,
        );
        await still(page);
        const there = {
          'by a press on a row': cell(page, 'held', 'name'),
          'by a press beside the chart': page.locator('#outside'),
          'with an arrow': cell(page, 'tests', 'name'),
          'with Tab, out of the page': page.locator('body'),
          'led by the page': page.locator('#outside'),
        }[way];
        await expect(there, `${steps} steps later`).toBeFocused();
      }
    });
  }

  test('the keyboard goes row by row, and out of the chart, while others change the plan', async ({ page }) => {
    test.setTimeout(60_000);
    await open(page, 'plan=big&zoom=week');
    const order = await page.evaluate(() => {
      const { gantt, plan } = window.page;
      const field = document.createElement('input');
      field.id = 'outside';
      document.body.prepend(field);
      let [there, timer] = [false, 0];
      const first = { ...plan.tasks.at(-1), id: 'new', name: 'New', parentId: null, position: 0 };
      const change = () => {
        gantt.apply(there ? { deletedTasks: ['new'] } : { tasks: [first as (typeof plan.tasks)[number]] });
        there = !there;
      };
      window.addEventListener('on', () => {
        timer = window.setInterval(change, 250);
      });
      window.addEventListener('off', () => clearInterval(timer));
      const inside = (id: string | null): string[] =>
        plan.tasks.flatMap((task) => (task.parentId === id ? [task.id, ...inside(task.id)] : []));
      return inside(null);
    });
    const storm = (on: boolean) => page.evaluate((blows) => window.dispatchEvent(new Event(blows)), on ? 'on' : 'off');
    await cell(page, 'g0', 'name').click();
    await storm(true);
    for (let n = 0; n < 30; n++) {
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(97); // at another moment of a change each time
    }
    await storm(false);
    await still(page);
    await expect(cell(page, order[30] ?? '', 'name')).toBeFocused();

    await storm(true);
    for (let n = 0; n < 12; n++) {
      await page.locator('os-gantt .b-grid-row .osg-name-cell').nth(3).click();
      await page.waitForTimeout(40 + n * 17);
      await page.keyboard.press('Shift+Tab');
      await page.waitForTimeout(300);
      await expect(page.locator('#outside'), `out for the ${n + 1}. time`).toBeFocused();
    }
  });

  test('the keyboard stays on its task where Bryntum moves it on, as the row that had it goes', async ({ page }) => {
    await open(page, 'plan=big&zoom=week');
    await cell(page, 't13', 'name').click();
    await page.evaluate(() => {
      const { gantt, plan } = window.page;
      const kept = [...plan.tasks.slice(-3), ...plan.tasks.filter(({ id }) => id === 't13')];
      gantt.tasks = kept.map((task) => ({ ...task, parentId: null }));
    });
    await still(page);
    await expect(page.locator('os-gantt .b-grid-sub-grid-locked .b-grid-row')).toHaveCount(5); // and the last one
    await expect(cell(page, 't13', 'name')).toBeFocused();

    // Away from a row that is scrolled out of sight: Bryntum puts it on the table's head meanwhile.
    await page.evaluate(() => {
      const { gantt, plan } = window.page;
      gantt.tasks = plan.tasks;
    });
    await still(page);
    await cell(page, 'g5', 'name').click();
    await page.evaluate(() => window.page.gantt.focusTask('t800'));
    await expect(page.locator('os-gantt .b-gantt-task-wrap[data-task-id="t800"]')).toBeFocused();
  });

  test('the keyboard is never taken out of a cell somebody types into', async ({ page }) => {
    await open(page, 'columns');
    await cell(page, 'osg-add-a-task', 'name').click();
    await page.keyboard.type('Cl');
    // As after each change, when the chart puts the keyboard back where it was.
    await page.evaluate(() => window.page.gantt.focusTask('held'));
    await still(page);
    await page.keyboard.type('ean');
    await page.keyboard.press('Enter');
    await expect(page.locator('os-gantt .b-grid-row', { hasText: 'Clean' })).toBeVisible();
  });

  type Pressed = Pick<KeyboardEventInit, 'key' | 'ctrlKey' | 'altKey' | 'metaKey'>;
  /** Presses `keys` on the chosen cell while the row of another task, "Paint", is being drawn. */
  const whileDrawn = (page: Page, keys: (string | Pressed)[]) =>
    page.evaluate((pressed) => {
      const { gantt } = window.page;
      const root = gantt.shadowRoot as ShadowRoot;
      // It hears of the new row before the chart goes on: the moment when no editor may open yet.
      const drawn = new MutationObserver(() => {
        if (!root.querySelector('.b-grid-row[data-id="paint"]')) return;
        drawn.disconnect();
        for (const one of pressed) {
          const key = typeof one === 'string' ? { key: one } : one;
          root.activeElement?.dispatchEvent(
            new KeyboardEvent('keydown', { ...key, bubbles: true, composed: true, cancelable: true }),
          );
        }
      });
      drawn.observe(root, { subtree: true, childList: true, attributes: true });
      const task = gantt.tasks.find((one) => one.id === 'live');
      gantt.apply({ tasks: [{ ...task, id: 'paint', name: 'Paint' } as (typeof gantt.tasks)[number]] });
    }, keys);
  const typing = (page: Page) => page.locator('os-gantt .b-cell-editor:not(.b-hidden) input');

  test('what is typed while another row is being drawn is all there', async ({ page }) => {
    await open(page, 'columns');
    await cell(page, 'osg-add-a-task', 'name').click();
    await whileDrawn(page, ['C', 'l', 'e', 'a', 'n', 'Enter', 'H', 'a', 'n', 'd', ' ', 'o', 'v', 'e', 'r', 'Enter']);
    for (const name of ['Clean', 'Hand over']) {
      await expect(page.locator('os-gantt .b-grid-row', { hasText: name })).toBeVisible();
    }
    await expect(row(page, 'paint')).toContainText('Paint');
    expect((await events(page)).map(({ title }) => title)).toEqual(['Clean', 'Hand over']);
  });

  test('a letter typed while rows are drawn replaces the cell’s value, and Escape and Tab do what they do', async ({
    page,
  }) => {
    await open(page, 'columns');
    await cell(page, 'texts', 'name').click();
    await whileDrawn(page, ['N', 'e', 'w', 'Enter']);
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'name', value: 'New' });

    await open(page, 'columns');
    await cell(page, 'texts', 'name').click();
    await whileDrawn(page, ['N', 'Escape', 'Escape']); // the first brings the old value back
    await expect(row(page, 'paint')).toBeVisible();
    await still(page);
    await expect(typing(page)).toHaveCount(0);
    await expect(cell(page, 'texts', 'name')).toHaveText('Texts');
    expect(await events(page)).toEqual([]);

    await open(page, 'columns');
    await cell(page, 'texts', 'name').click();
    await whileDrawn(page, ['N', 'Tab', ...'19/02/2027', 'Enter']);
    await expect
      .poll(() => events(page))
      .toEqual([
        { name: 'edit', id: 'texts', key: 'name', value: 'N' },
        { name: 'edit', id: 'texts', key: 'start', value: '2027-02-19' },
      ]);
    await expect(cell(page, 'texts', 'start')).toHaveText('19 Feb 2027');
    await expect(typing(page)).toHaveCount(0);
  });

  test('a letter that takes AltGr or Option is written, and a shortcut isn’t', async ({ page }) => {
    await open(page, 'columns');
    await cell(page, 'texts', 'name').click();
    await whileDrawn(page, [
      'N',
      { key: '@', ctrlKey: true, altKey: true }, // AltGr as Windows says it
      { key: '€', altKey: true }, // Option on a Mac
      { key: 'b', ctrlKey: true },
      { key: 'i', metaKey: true },
      { key: 'Dead', ctrlKey: true, altKey: true },
      '!',
      'Enter',
    ]);
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'name', value: 'N@€!' });
  });

  test('what is typed into a task that somebody deletes goes nowhere else', async ({ page }) => {
    await open(page, 'columns');
    /**
     * Presses `keys` on a task while it's being deleted: after `wait` steps, or (null) at the very moment when Bryntum
     * counts the next task as focused and the keyboard is still on this one. Returns whether there was such a moment.
     */
    const pressWhileItGoes = async (id: string, wait: number | null, keys: string[]) => {
      await page.evaluate((as) => {
        const { gantt, plan } = window.page;
        const texts = plan.tasks.find((one) => one.id === 'texts');
        if (texts) gantt.apply({ tasks: [{ ...texts, id: as, name: 'Gone' }] });
      }, id);
      await cell(page, id, 'name').click();
      return page.evaluate(
        ({ id, wait, keys }) => {
          const { gantt, bryntum } = window.page;
          const root = gantt.shadowRoot as ShadowRoot;
          const widget = bryntum();
          const press = () => {
            for (const key of keys) {
              root.activeElement?.dispatchEvent(
                new KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true }),
              );
            }
          };
          return new Promise<boolean>((resolve) => {
            const steps = async (most: number, until: () => boolean) => {
              for (let n = 0; n < most && !until(); n++) await null;
              return until();
            };
            if (wait === null) {
              // The store says it as soon as the row is out of it; the focus goes on in the steps right after that.
              widget.taskStore.on('remove', async () => {
                const came = await steps(100, () => widget.focusedCell?.record?.id !== id);
                if (came) press();
                resolve(came);
              });
            }
            gantt.apply({ deletedTasks: [id] });
            if (wait === null) return;
            void steps(wait, () => false).then(() => {
              if (widget.focusedCell?.record?.id === id) press();
              resolve(true);
            });
          });
        },
        { id, wait, keys },
      );
    };
    const typed = ['N', 'e', 'w', 'Enter', 'x', 'Enter'];
    for (const [wait, keys] of [
      [null, ['Enter']],
      [null, ['Delete']],
      [null, typed],
      [0, typed],
      [3, typed],
      [5, typed],
    ] as const) {
      const id = `gone-${wait}-${keys.join('')}`;
      const when = `${keys} after ${wait ?? 'just so many'} steps`;
      expect(await pressWhileItGoes(id, wait, [...keys]), when).toBe(true);
      await expect(row(page, id)).toHaveCount(0);
      await still(page);
      expect(
        (await events(page)).filter((event) => event.id !== id),
        when,
      ).toEqual([]);
      await expect(typing(page), when).toHaveCount(0);
    }
    // And the keyboard isn't lost.
    await cell(page, 'held', 'start').click();
    await cell(page, 'tests', 'name').click();
    await page.keyboard.type('Trials');
    await page.keyboard.press('Enter');
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'tests', key: 'name', value: 'Trials' });
  });

  test('a number’s cell takes no letter, whether rows are being drawn or not', async ({ page }) => {
    await open(page, 'columns');
    await cell(page, 'screens', 'cost').click();
    await page.keyboard.press('a');
    await expect(typing(page)).toHaveValue('2,400');
    await page.keyboard.type('1b5');
    await expect(typing(page)).toHaveValue('15'); // typed over what was there
    await page.keyboard.press('Escape'); // brings the value back
    await page.keyboard.press('Escape');
    await expect(typing(page)).toHaveCount(0);
    await whileDrawn(page, ['a']);
    await expect(typing(page)).toHaveValue('2,400');
    await page.keyboard.press('Escape');
    await expect(typing(page)).toHaveCount(0);

    await open(page, 'columns');
    await cell(page, 'screens', 'cost').click();
    await whileDrawn(page, ['a', '1', 'b', '5', '6', 'Backspace', 'Enter']);
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'screens', key: 'cost', value: 15 });
  });

  test('Enter edits, F2 edits, Tab goes on, Escape leaves, Delete deletes', async ({ page }) => {
    await open(page, 'columns');
    await cell(page, 'texts', 'name').click();
    const input = page.locator('os-gantt .b-cell-editor:not(.b-hidden) input');
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue('Texts');
    await page.keyboard.press('Tab');
    await expect(input).toHaveValue(/18\/02\/2027/);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(input).toHaveCount(0);
    await cell(page, 'texts', 'name').click();
    await page.keyboard.press('F2');
    await expect(input).toHaveValue('Texts');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Delete');
    expect(await last(page)).toEqual({ name: 'delete', ids: ['texts'] });
    await expect(live(page)).toHaveText('Texts deleted');
    await expect(row(page, 'texts')).toHaveCount(0);
    await expect(cell(page, 'tests', 'name')).toBeFocused();
    await cell(page, 'held', 'name').click();
    await page.keyboard.press('Delete');
    await expect(live(page)).toHaveText('Held by others can’t be changed here.');
    await page.keyboard.press('Enter');
    expect(await last(page)).toEqual({ name: 'open', id: 'held' });
  });
});

test.describe('a menu of the page’s', () => {
  const asked = async (page: Page) => (await events(page)).filter(({ name }) => name === 'menu');
  const ids = async (page: Page) => [...(((await last(page))?.ids as string[] | undefined) ?? [])].sort();
  test('is asked for with the right button, on a row and on a bar, where the pointer is', async ({ page }) => {
    await open(page);
    const [name, screens] = [await box(cell(page, 'pages', 'name')), await grab(page, 'screens')];
    await page.mouse.click(name.x + 60, name.middle, { button: 'right' });
    await expect
      .poll(() => asked(page))
      .toEqual([{ name: 'menu', id: 'pages', ids: ['pages'], x: Math.round(name.x + 60), y: expect.any(Number) }]);
    await page.mouse.click(...screens, { button: 'right' });
    await expect.poll(async () => (await asked(page)).length).toBe(2);
    const [, second] = await asked(page);
    expect(second).toMatchObject({ id: 'screens', ids: ['screens'] });
    expect(Math.abs(Number(second?.x) - screens[0])).toBeLessThan(2);
    expect(Math.abs(Number(second?.y) - screens[1])).toBeLessThan(2);
    // It opens nothing, moves nothing and starts no drag.
    await page.mouse.move(screens[0] + 90, screens[1], { steps: 4 });
    await still(page);
    expect((await events(page)).filter(({ name }) => name !== 'menu')).toEqual([]);
  });

  test('brings all chosen rows, or only the one it is asked for on', async ({ page }) => {
    await open(page);
    await cell(page, 'screens', 'name').click();
    await cell(page, 'pages', 'name').click({ modifiers: ['ControlOrMeta'] });
    await cell(page, 'texts', 'name').click({ modifiers: ['ControlOrMeta'] });
    await cell(page, 'pages', 'name').click({ button: 'right' });
    await expect.poll(() => ids(page)).toEqual(['pages', 'screens', 'texts']);
    await expect(page.locator('os-gantt .b-grid-sub-grid-locked .b-grid-row.b-selected')).toHaveCount(3);
    await page.mouse.click(...(await grab(page, 'screens')), { button: 'right' });
    await expect.poll(async () => (await asked(page)).length).toBe(2);
    expect(await ids(page)).toEqual(['pages', 'screens', 'texts']);
    await cell(page, 'tests', 'name').click({ button: 'right' });
    await expect.poll(async () => (await last(page))?.ids).toEqual(['tests']);
    await expect(page.locator('os-gantt .b-grid-sub-grid-locked .b-grid-row.b-selected')).toHaveCount(1);
  });

  for (const what of ['the menu', 'Delete'] as const) {
    test(`a chosen row that was folded away doesn’t go along with ${what}`, async ({ page }) => {
      await open(page);
      await cell(page, 'screens', 'name').click();
      await cell(page, 'tests', 'name').click({ modifiers: ['ControlOrMeta'] });
      await row(page, 'design').locator('.b-tree-expander').click();
      await expect(row(page, 'screens')).toHaveCount(0);
      if (what === 'the menu') await cell(page, 'tests', 'name').click({ button: 'right' });
      else {
        await page.evaluate(() => window.page.gantt.focusTask('tests'));
        await page.keyboard.press('Delete');
      }
      const name = what === 'the menu' ? 'menu' : 'delete';
      await expect.poll(() => last(page)).toMatchObject({ name, ids: ['tests'] });
    });
  }

  for (const key of ['ContextMenu', 'Shift+F10']) {
    test(`is asked for with ${key}, at the cell or the bar with the keyboard, which keeps it`, async ({ page }) => {
      await open(page);
      await cell(page, 'pages', 'name').click();
      await page.keyboard.press(key);
      const name = await box(cell(page, 'pages', 'name'));
      await expect.poll(async () => (await asked(page)).length).toBe(1);
      const first = await last(page);
      expect(first).toMatchObject({ id: 'pages', ids: ['pages'] });
      expect(Math.abs(Number(first?.x) - name.x)).toBeLessThan(2);
      expect(Math.abs(Number(first?.y) - name.y - name.height)).toBeLessThan(2);
      await page.evaluate(() => window.page.gantt.focusTask('screens'));
      await expect(bar(page, 'screens')).toBeFocused();
      await page.keyboard.press(key);
      await expect.poll(async () => (await asked(page)).length).toBe(2);
      const screens = await box(bar(page, 'screens'));
      const second = await last(page);
      expect(second).toMatchObject({ id: 'screens', ids: ['screens'] });
      expect(Math.abs(Number(second?.x) - screens.x)).toBeLessThan(2);
      await expect(bar(page, 'screens')).toBeFocused();
    });
  }

  test('isn’t asked for at a heading, at the last row or in an editor', async ({ page }) => {
    await open(page, 'columns');
    await page.locator('os-gantt .b-grid-header').first().click({ button: 'right' });
    await page.locator('os-gantt .osg-add').first().click({ button: 'right' });
    await cell(page, 'pages', 'name').dblclick();
    await page.locator('os-gantt .b-editor input').click({ button: 'right' });
    await page.keyboard.press('Shift+F10');
    await still(page);
    expect(await asked(page)).toEqual([]);
  });

  test('leaves the browser’s own where the page shows none, and comes on a chart to read too', async ({ page }) => {
    await open(page, 'readonly');
    await page.evaluate(() => {
      const seen: boolean[] = [];
      Object.assign(window, { seen });
      window.addEventListener('contextmenu', (event) => setTimeout(() => seen.push(event.defaultPrevented), 0), true);
    });
    const seen = () => page.evaluate(() => (window as unknown as { seen: boolean[] }).seen);
    await cell(page, 'pages', 'name').click({ button: 'right' });
    await expect.poll(seen).toEqual([true]);
    await page.evaluate(() => {
      window.page.menu = false;
    });
    await page.keyboard.press('Escape');
    await cell(page, 'screens', 'name').click({ button: 'right' });
    await expect.poll(seen).toEqual([true, false]);
    await expect.poll(async () => (await asked(page)).length).toBe(2);
  });

  test('is asked for by a finger held on a row or a bar, and the finger does nothing else then', async ({ page }) => {
    await open(page);
    /** Holds a finger there as a browser tells of it, and lets go; `by`: how far it moved meanwhile. */
    const hold = async (target: Locator, ms: number, by = 0) => {
      const at = await box(target);
      const [x, y] = [at.x + 24, at.middle];
      const send = (type: string, clientX = x) =>
        target.dispatchEvent(type, {
          pointerType: 'touch',
          pointerId: 7,
          isPrimary: true,
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0,
          buttons: type === 'pointerup' ? 0 : 1,
          clientX,
          clientY: y,
        });
      await send('pointerdown');
      if (by) await send('pointermove', x + by);
      await page.waitForTimeout(ms);
      await send('pointerup', x + by);
      await send('click', x + by);
      await still(page);
    };
    /** How many clicks the chart gets to hear of. */
    const clicks = () => page.evaluate(() => (window as unknown as { clicks: number }).clicks);
    await page.evaluate(() => {
      Object.assign(window, { clicks: 0 });
      const count = () => {
        (window as unknown as { clicks: number }).clicks += 1;
      };
      window.page.gantt.shadowRoot?.addEventListener('click', count);
    });
    const told = async () => (await events(page)).filter(({ name }) => name === 'menu').map(({ id }) => id);
    await hold(cell(page, 'pages', 'name'), 650);
    expect(await told()).toEqual(['pages']);
    await hold(bar(page, 'screens'), 650);
    expect(await told()).toEqual(['pages', 'screens']);
    expect(await clicks()).toBe(0);
    await hold(bar(page, 'screens'), 650, 14); // moved: no menu, and a click as ever
    await hold(bar(page, 'texts'), 50);
    expect(await told()).toEqual(['pages', 'screens']);
    expect(await clicks()).toBe(2);
  });

  test('is asked for by a real finger too, which scrolls the chart as ever when it moves', async ({
    browser,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'only Chromium takes real touches from a test');
    const context = await browser.newContext({ hasTouch: true, viewport: { width: 1000, height: 700 } });
    const page = await context.newPage();
    await open(page);
    const cdp = await context.newCDPSession(page);
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: { x: number; y: number }[]) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    const at = await box(bar(page, 'screens'));
    await send('touchStart', [{ x: at.x + 30, y: at.middle }]);
    await expect.poll(async () => (await asked(page)).length).toBe(1);
    await page.waitForTimeout(400); // the browser's own event comes about now
    await send('touchEnd', []);
    await still(page);
    expect(await events(page)).toEqual([
      { name: 'menu', id: 'screens', ids: ['screens'], x: expect.any(Number), y: expect.any(Number) },
    ]);
    await send('touchStart', [{ x: at.x + 130, y: at.middle }]);
    for (let i = 1; i < 8; i++) await send('touchMove', [{ x: at.x + 130 - 15 * i, y: at.middle }]);
    await page.waitForTimeout(700);
    await send('touchEnd', []);
    await still(page);
    expect(await asked(page)).toHaveLength(1);
    expect(Math.abs((await box(bar(page, 'screens'))).x - at.x)).toBeGreaterThan(40);
    expect((await events(page)).filter(({ name }) => name !== 'menu')).toEqual([]);
    await context.close();
  });
});

test.describe('the table’s width', () => {
  const table = (page: Page) => page.locator('os-gantt .b-grid-sub-grid-locked').first();
  const axis = (page: Page) => page.locator('os-gantt .b-grid-sub-grid-normal').first();
  /** All of the table's columns; of their cells only those in view are there. */
  const heads = (page: Page) => page.locator('os-gantt .b-grid-headers-locked .b-grid-header');
  /** 0 while it's being made anew. */
  const wide = async (page: Page) => Math.round((await table(page).boundingBox())?.width ?? 0);
  const resize = (page: Page, width: number) => page.setViewportSize({ width, height: 800 });
  /** How far along the time axis's own edge a bar stands: what the reader sees of the chart. */
  const place = async (page: Page, id: string) => (await box(bar(page, id))).x - (await box(axis(page))).x;
  const columns = (page: Page, count: number) =>
    page.evaluate((to) => {
      window.page.gantt.columns = window.page.columns(to);
    }, count);
  /** Takes the splitter with the mouse, and lets go of it `by` pixels further. */
  const pull = async (page: Page, by: number) => {
    const { x, width } = await box(table(page));
    await page.mouse.move(x + width, 500);
    await page.mouse.down();
    await page.mouse.move(x + width + by / 2, 500, { steps: 3 });
    await page.mouse.move(x + width + by, 500, { steps: 3 });
    await page.mouse.up();
  };

  for (const [width, two, fifteen] of [
    [1280, 322, 768],
    [800, 322, 480],
    [360, 148, 148],
  ] as const) {
    test(`is its columns’, and at most 60 % of the element’s, at ${width} pixels`, async ({ page }) => {
      await resize(page, width);
      for (const [count, expected] of [
        [2, two],
        [15, fifteen],
      ] as const) {
        await open(page, `columns=${count}`);
        expect(await wide(page), `${count} columns`).toBe(expected);
        // The chart has the rest, and shows the plan there.
        const chart = await box(axis(page));
        expect(chart.x + chart.width).toBeGreaterThan(width - 2);
        expect(chart.width).toBeGreaterThan(width - expected - 12);
        const { x } = await box(bar(page, 'concept'));
        expect(x).toBeGreaterThanOrEqual(expected);
        expect(x).toBeLessThan(width);
        // The same when the columns come later.
        await columns(page, count === 2 ? 15 : 2);
        await expect.poll(() => wide(page)).toBe(count === 2 ? fifteen : two);
      }
    });
  }

  test('follows the element’s, and moves nothing in the chart', async ({ page }) => {
    await resize(page, 1280);
    await open(page, 'columns=15');
    await axis(page).evaluate((element) => {
      element.scrollLeft += 137;
    });
    await still(page);
    const before = await place(page, 'texts');
    for (const [width, expected] of [
      [1000, 600],
      [700, 420],
      [1280, 768],
    ] as const) {
      await resize(page, width);
      await expect.poll(() => wide(page)).toBe(expected);
      await still(page);
      expect(Math.abs((await place(page, 'texts')) - before), `at ${width}`).toBeLessThan(1);
    }
  });

  test('is where the reader pulled it, whatever comes', async ({ page }) => {
    await resize(page, 1280);
    await open(page, 'columns=15');
    // A click on the splitter pulls nothing.
    await pull(page, 0);
    await resize(page, 1000);
    await expect.poll(() => wide(page)).toBe(600);
    await resize(page, 1280);
    await expect.poll(() => wide(page)).toBe(768);
    await pull(page, 132);
    const pulled = await wide(page);
    expect(Math.abs(pulled - 900)).toBeLessThan(3);
    for (const count of [2, 15]) {
      await columns(page, count);
      await expect(heads(page)).toHaveCount(count);
      await still(page);
      expect(await wide(page), `${count} columns`).toBe(pulled);
    }
    await page.evaluate(() => {
      const { gantt, plan } = window.page;
      gantt.tasks = plan.tasks.filter(({ id }) => id !== 'concept');
    });
    await expect(row(page, 'concept')).toHaveCount(0);
    expect(await wide(page)).toBe(pulled);
    await resize(page, 1100);
    await still(page);
    expect(await wide(page)).toBe(pulled);
    // Where there's no room for it some of the chart stays in sight, and it's back with the room.
    await resize(page, 800);
    await expect.poll(() => wide(page)).toBe(700);
    await columns(page, 2);
    await still(page);
    expect(await wide(page)).toBe(700);
    await resize(page, 360);
    await expect.poll(() => wide(page)).toBe(148);
    await pull(page, 60);
    await resize(page, 1280);
    await expect.poll(() => wide(page)).toBe(pulled);
    // Also after the page took it out and put it back.
    await page.evaluate(() => {
      const { gantt } = window.page;
      gantt.remove();
      document.body.append(gantt);
    });
    await expect(bar(page, 'texts')).toBeVisible();
    expect(await wide(page)).toBe(pulled);
    // All the way, if the reader likes.
    await pull(page, 1278 - pulled);
    const all = await wide(page);
    expect(all).toBeGreaterThan(1260);
    await columns(page, 15);
    await still(page);
    expect(await wide(page)).toBe(all);
  });

  test('leaves the other columns to be scrolled to', async ({ page }) => {
    await resize(page, 1280);
    await open(page, 'columns=15');
    const input = page.locator('os-gantt .b-cell-editor:not(.b-hidden) input');
    const before = await place(page, 'texts');
    const seen = async (of: Locator) => {
      if ((await of.count()) === 0) return false;
      const [{ x, width }, edge] = [await box(of), await box(table(page))];
      return x >= edge.x - 1 && x + width <= edge.x + edge.width + 1;
    };
    const far = cell(page, 'texts', 'field-8');
    const head = heads(page).last();
    expect(await seen(far)).toBe(false);
    // The wheel, in the table.
    await page.mouse.move(300, 300);
    await page.mouse.wheel(3000, 0);
    await expect.poll(() => seen(far)).toBe(true);
    await expect.poll(async () => Math.abs((await box(head)).x - (await box(far)).x)).toBeLessThan(2);
    await page.mouse.wheel(-3000, 0);
    await expect.poll(() => seen(cell(page, 'texts', 'number'))).toBe(true);
    // The keyboard: each cell that gets it is seen, and so is an editor.
    await cell(page, 'texts', 'name').click();
    for (let step = 2; step < 15; step++) {
      await page.keyboard.press('ArrowRight');
      const focused = page.locator('os-gantt .b-grid-sub-grid-locked .b-grid-cell:focus');
      await expect(focused).toHaveAttribute('aria-colindex', `${step + 1}`);
      await expect.poll(() => seen(focused)).toBe(true);
    }
    await expect(far).toBeFocused();
    await page.keyboard.press('Home');
    await cell(page, 'texts', 'name').dblclick();
    for (let step = 0; step < 13; step++) {
      await expect(input).toBeFocused();
      await expect.poll(() => seen(input)).toBe(true);
      await page.keyboard.press('Tab');
    }
    await page.keyboard.press('Escape');
    expect(Math.abs((await place(page, 'texts')) - before)).toBeLessThan(1);
  });

  test('new columns leave the keyboard where it is, or on the task’s name once its column is gone', async ({
    page,
  }) => {
    await resize(page, 1280);
    await open(page, 'columns=15');
    await cell(page, 'texts', 'name').click();
    for (let step = 2; step < 15; step++) await page.keyboard.press('ArrowRight');
    const far = cell(page, 'texts', 'field-8');
    await expect(far).toBeFocused();
    await page.mouse.move(300, 300);
    await page.mouse.wheel(-3000, 0); // the cell is out of sight
    await expect.poll(() => table(page).evaluate((element) => element.scrollLeft)).toBe(0);
    await page.evaluate(() => {
      const { gantt, columns } = window.page;
      gantt.columns = columns(15).map((column) => ({ ...column, label: `${column.label}!` }));
    });
    await expect(heads(page).last()).toHaveText('Field 8!');
    await expect(far).toBeFocused();
    const [{ x, width }, edge] = [await box(far), await box(table(page))];
    expect(x + width).toBeLessThanOrEqual(edge.x + edge.width + 1);
    await columns(page, 14);
    await expect(heads(page)).toHaveCount(14);
    await expect(cell(page, 'texts', 'name')).toBeFocused();
  });

  test('a finger scrolls the columns', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'only Chromium’s protocol sends real touches');
    await resize(page, 800);
    await open(page, 'columns=15');
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: string, x?: number) =>
      cdp.send('Input.dispatchTouchEvent', {
        type: type as 'touchStart',
        touchPoints: x === undefined ? [] : [{ x, y: 300 }],
      });
    const before = await place(page, 'texts');
    await touch('touchStart', 400);
    for (let x = 380; x >= 100; x -= 20) await touch('touchMove', x);
    await touch('touchEnd');
    await expect.poll(() => table(page).evaluate((element) => element.scrollLeft)).toBeGreaterThan(200);
    expect(await events(page)).toEqual([]);
    expect(Math.abs((await place(page, 'texts')) - before)).toBeLessThan(1);
  });

  test('new columns leave the chart and the table where they are', async ({ page }) => {
    await resize(page, 1280);
    for (const zoom of ['week', 'month', 'quarter'] as const) {
      await open(page, `columns=15&zoom=${zoom}`);
      await axis(page).evaluate((element) => {
        element.scrollLeft += 43;
      });
      await table(page).evaluate((element) => {
        element.scrollLeft = 210;
      });
      await still(page);
      const before = await place(page, 'texts');
      for (const count of [14, 2, 15]) {
        await columns(page, count);
        await expect(heads(page)).toHaveCount(count);
        await still(page);
        expect(Math.abs((await place(page, 'texts')) - before), `${zoom}, ${count} columns`).toBeLessThan(1);
        if (count !== 14) continue;
        expect(await table(page).evaluate((element) => element.scrollLeft)).toBe(210);
        const [head, below] = [await box(heads(page).nth(4)), await box(cell(page, 'texts', 'duration'))];
        expect(Math.abs(head.x - below.x)).toBeLessThan(1);
      }
    }
  });
});

test.describe('on a page', () => {
  test('a finger scrolls and taps, and drags nothing', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'only Chromium’s protocol sends real touches');
    await open(page);
    await page.evaluate(() => {
      window.page.menu = false; // it holds so long that the menu is asked for too
    });
    const cdp = await page.context().newCDPSession(page);
    const at = await box(bar(page, 'texts'));
    const point = (x: number) => [{ x, y: at.middle }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(at.x + 20) });
    await page.waitForTimeout(500); // longer than the hold after which Bryntum would take the bar
    for (let i = 1; i < 8; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(at.x + 20 + 12 * i) });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await still(page);
    expect((await events(page)).filter(({ name }) => name !== 'menu')).toEqual([]);
    const now = await box(bar(page, 'texts'));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: now.x + 20, y: now.middle }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => last(page)).toEqual({ name: 'open', id: 'texts' });
  });

  test('shows its plan at once when it is put back while a bar waits', async ({ page }) => {
    await open(page);
    await mode(page, 'hold');
    const from = await grab(page, 'texts');
    await pull(page, from, [from[0] + 3 * (await dayWidth(page)), from[1]]);
    await expect.poll(async () => (await last(page))?.name).toBe('place');
    await page.evaluate(() => {
      window.page.gantt.remove();
      document.body.append(window.page.gantt);
    });
    await expect(bar(page, 'texts')).toBeVisible();
    await expect(bar(page, 'texts')).toHaveClass(/osg-pending/);
    await page.evaluate(() => window.page.settle(true));
    await expect(cell(page, 'texts', 'start')).toHaveText('21 Feb 2027');
    await expect(bar(page, 'texts')).not.toHaveClass(/osg-pending/);
  });

  test('is the same after it was taken out of the page, hidden or moved, whatever it was doing', async ({ page }) => {
    await open(page);
    const before = await box(bar(page, 'texts'));
    await page.evaluate(async () => {
      const { gantt, plan } = window.page;
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      for (const ms of [-1, 0, 1, 4, 10, 30, 80]) {
        gantt.apply({ tasks: plan.tasks.slice(0, 6) });
        if (ms >= 0) await wait(ms);
        gantt.remove();
        if (ms > 3) await wait(ms);
        document.body.append(gantt);
      }
    });
    await expect(bar(page, 'texts')).toBeVisible();
    await expect.poll(async () => (await box(bar(page, 'texts'))).x).toBeCloseTo(before.x, 0);
    await mode(page, 'hold');
    const from = await grab(page, 'texts');
    await pull(page, from, [from[0] + 3 * (await dayWidth(page)), from[1]]);
    await expect.poll(() => last(page)).toEqual({ name: 'place', id: 'texts', start: '2027-02-21' });
    await page.evaluate(() => {
      const { gantt, settle } = window.page;
      gantt.remove();
      settle(true);
      gantt.hidden = true;
      gantt.style.display = 'none';
      document.body.append(gantt);
    });
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      window.page.gantt.style.display = '';
      window.page.gantt.hidden = false;
      window.page.mode = 'yes';
    });
    await expect(bar(page, 'texts')).toBeVisible();
    // A drawn bar that waits, which Bryntum itself holds.
    await mode(page, 'hold');
    const { middle } = await box(row(page, 'open'));
    const { x } = await box(bar(page, 'screens'));
    await pull(page, [x + 3, middle], [x + 60, middle]);
    await expect.poll(async () => (await last(page))?.name).toBe('draw');
    await page.evaluate(() => {
      const { gantt, settle } = window.page;
      gantt.remove();
      document.body.append(gantt);
      settle(false, 'No');
      window.page.mode = 'yes';
    });
    await still(page);
    await expect(bar(page, 'open')).toHaveCount(0);
    // And a pulled link that waits.
    await mode(page, 'hold');
    await over(page, 'concept');
    const knob = await box(bar(page, 'concept').locator('.b-sch-terminal-end'));
    const onto = await box(bar(page, 'pages'));
    await pull(page, [knob.x + knob.width / 2, knob.middle], [onto.x + 20, onto.middle]);
    await expect.poll(async () => (await last(page))?.name).toBe('link');
    await page.evaluate(() => {
      const { gantt, settle } = window.page;
      gantt.remove();
      document.body.append(gantt);
      settle(false, 'No');
      window.page.mode = 'yes';
    });
    await still(page);
    const day = await dayWidth(page);
    await expect
      .poll(async () => (await box(bar(page, 'texts'))).x - (await box(bar(page, 'screens'))).x)
      .toBeCloseTo(15 * day, 0);
    const again = await grab(page, 'texts');
    await pull(page, again, [again[0] + day, again[1]]);
    await expect.poll(() => last(page)).toEqual({ name: 'place', id: 'texts', start: '2027-02-22' });
  });

  test('can be taken out of the page right after its language or columns changed', async ({ page }) => {
    await open(page, 'columns');
    await page.evaluate(async () => {
      const { gantt } = window.page;
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      // A new widget scrolls to where the old one was, in a step or two of its own: taken out at each moment of that.
      for (const [turn, ms] of [0, 1, 2, 4, 6, 8, 12, 16, 24, 32, 50].entries()) {
        const columns = gantt.columns ?? [];
        if (turn % 2) gantt.locale = gantt.locale === 'de' ? 'en-GB' : 'de';
        else gantt.columns = columns.length > 5 ? columns.slice(0, 5) : [...columns, { key: 'x', label: 'X' }];
        await wait(ms);
        gantt.remove();
        await wait(60);
        document.body.append(gantt);
        await wait(250);
      }
    });
    await expect(bar(page, 'texts')).toBeVisible();
  });

  for (const change of ['columns', 'locale', 'words', 'readOnly', 'narrow', 'its own column', 'put back'] as const) {
    test(`asks for what is being typed before the chart is made anew: ${change}`, async ({ page }) => {
      await open(page, 'columns');
      const input = page.locator('os-gantt .b-cell-editor:not(.b-hidden) input');
      const [key, text, value] = change === 'its own column' ? ['cost', '12', 12] : ['name', 'More', 'More'];
      const alter = async () => {
        if (change === 'narrow') await page.setViewportSize({ width: 420, height: 700 }); // a tablet is turned
        await page.evaluate((what) => {
          const { gantt } = window.page;
          if (what === 'columns') gantt.columns = gantt.columns?.map((column) => ({ ...column, label: 'Other' }));
          if (what === 'locale') gantt.locale = 'de';
          if (what === 'words') gantt.words = { task: 'step', tasks: 'steps' };
          if (what === 'readOnly') gantt.readOnly = true;
          if (what === 'its own column') gantt.columns = gantt.columns?.filter((column) => column.key !== 'cost');
          if (what === 'put back') {
            const { parentElement } = gantt;
            gantt.remove();
            parentElement?.append(gantt);
          }
        }, change);
      };
      // Nothing was typed yet: nothing is asked for, and what is typed then is heard.
      await mode(page, 'hold');
      await cell(page, 'live', 'name').dblclick();
      await expect(input).toBeFocused();
      if (change === 'columns') {
        await page.evaluate(() => {
          window.page.gantt.words = { task: 'job', tasks: 'jobs' };
        });
        await expect(input).toHaveCount(0);
        await expect(cell(page, 'live', 'name')).toBeFocused();
        await page.keyboard.type('Go');
        await expect(input).toHaveValue('Go');
        await page.keyboard.press('Escape');
      }
      await page.keyboard.press('Escape');
      await expect(input).toHaveCount(0);
      expect(await events(page)).toEqual([]);

      await cell(page, 'texts', key).dblclick();
      await expect(input).toBeFocused();
      await page.keyboard.type(text);
      await alter();
      const asked = { name: 'edit', id: 'texts', key, value };
      await expect.poll(() => events(page)).toEqual([asked]);
      await expect(input).toHaveCount(0);
      if (change !== 'put back') {
        // What is typed on was meant for that cell, and changes no other and not this one again.
        await page.keyboard.type('!1');
        await page.keyboard.press('Backspace');
        await page.keyboard.press('Enter');
      }
      if (change !== 'its own column') {
        await expect(cell(page, 'texts', key)).toHaveText(text);
        await expect(cell(page, 'texts', key).locator('.osg-pending')).toHaveCount(1);
      }
      await page.evaluate(() => window.page.settle(true));
      if (change === 'its own column') {
        await expect(cell(page, 'texts', key)).toHaveCount(0);
        await expect(toast(page), 'nobody sees it in a column that is gone').toHaveText('Texts: Cost changed');
      } else {
        await expect(cell(page, 'texts', key).locator('.osg-pending')).toHaveCount(0);
        await expect(cell(page, 'texts', key)).toHaveText(text);
        await expect(toast(page)).toHaveCount(0);
      }
      await still(page);
      await expect(input).toHaveCount(0);
      expect(await events(page)).toEqual([asked]);
    });
  }

  test('says it when what was typed isn’t taken, and its column is gone by then', async ({ page }) => {
    await open(page, 'columns');
    const less = (key: string) =>
      page.evaluate((gone) => {
        const { gantt } = window.page;
        gantt.columns = gantt.columns?.filter((column) => column.key !== gone);
      }, key);
    const close = () => page.locator('os-gantt .os-toast button').click();
    // The host's reason, if it gives one.
    await mode(page, 'no');
    await cell(page, 'texts', 'end').dblclick();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('01/03/2027');
    await less('end');
    await expect(toast(page)).toHaveText('Held by <b>Foundation</b>, which ends on 5 March.');
    await close();
    // And without one what is lost: the field isn't there any more.
    await mode(page, 'hold');
    await cell(page, 'texts', 'cost').dblclick();
    await page.keyboard.type('1234');
    await less('cost');
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'cost', value: 1234 });
    await page.evaluate(() => window.page.settle(false));
    await expect(toast(page)).toHaveText('“Cost” is no longer shown, and “1234” wasn’t saved.');
    await close();
    const asked = (await events(page)).length;
    // Something impossible: the same, and nobody is asked.
    await cell(page, 'texts', 'duration').dblclick();
    await page.keyboard.type('half a day');
    await less('number');
    await expect(toast(page)).toHaveText('“half a day” doesn’t fit in “Duration”, and wasn’t saved.');
    await close();
    await cell(page, 'texts', 'duration').dblclick();
    await page.keyboard.type('half a day');
    await less('duration');
    await expect(toast(page)).toHaveText('“Duration” is no longer shown, and “half a day” wasn’t saved.');
    await expect(page.locator('os-gantt .b-editing')).toHaveCount(0);
    expect(await events(page)).toHaveLength(asked);
  });

  test('leaves it to the page to say why a task goes that the reader changed themselves', async ({ page }) => {
    await open(page, 'columns');
    await mode(page, 'plain');
    await cell(page, 'texts', 'name').dblclick();
    await page.keyboard.type('Words');
    await page.keyboard.press('Enter');
    // As with a filter that it doesn't match any more: first what the server made of it, then the yes.
    await page.evaluate(() => window.page.gantt.apply({ deletedTasks: ['texts'] }));
    await expect(row(page, 'texts')).toHaveCount(0);
    await expect(live(page)).toHaveText('Words: Task changed');
    await expect(toast(page)).toHaveCount(0);
  });

  test('asks for the new task whose name is being typed before other columns come', async ({ page }) => {
    await open(page, 'columns');
    await cell(page, 'osg-add-a-task', 'name').dblclick();
    await page.keyboard.type('Paint');
    await page.evaluate(() => {
      window.page.gantt.columns = window.page.gantt.columns?.slice(0, 4);
    });
    await expect.poll(() => events(page)).toEqual([{ name: 'draw', id: null, title: 'Paint', start: null, end: null }]);
    await expect(live(page)).toHaveText('Task added');
    await expect(page.locator('os-gantt .b-tree-cell-value', { hasText: 'Paint' })).toHaveCount(1);
  });

  test('a page that takes the chart away while somebody types is asked at once', async ({ page }) => {
    await open(page, 'columns');
    const input = page.locator('os-gantt .b-cell-editor:not(.b-hidden) input');
    const leave = () =>
      page.evaluate(() => {
        const { gantt, events } = window.page;
        const before = events.length;
        const told = gantt.finishEditing();
        const asked = events.slice(before);
        const { parentElement } = gantt;
        gantt.remove();
        parentElement?.append(gantt);
        return { told, asked, more: events.length - before - asked.length };
      });
    const type = async (key: string, text: string) => {
      await cell(page, 'texts', key).dblclick();
      await expect(input.first()).toBeFocused();
      if (text) await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type(text);
    };
    const edit = (key: string, value: unknown) => ({ name: 'edit', id: 'texts', key, value });
    for (const [key, text, asked, told] of [
      ['name', '', []],
      ['start', '', []],
      ['owner', '', []],
      ['name', 'Words', [edit('name', 'Words')]],
      ['start', '19/02/2027', [edit('start', '2027-02-19')]],
      ['duration', '2 weeks', [edit('duration', 14)]],
      ['cost', '77', [edit('cost', 77)]],
      ['duration', 'half a day', [], '“half a day” doesn’t fit in “Duration”, and wasn’t saved.'],
    ] as const) {
      await type(key, text);
      expect(await leave(), `${key}: ${text}`).toEqual({ ...(told && { told }), asked, more: 0 });
      await expect(input).toHaveCount(0);
      await still(page);
    }
    expect(await leave(), 'nobody types').toEqual({ asked: [], more: 0 });
  });

  test('what Enter has just ended is asked for once, when the page ends it at the same moment', async ({ page }) => {
    await open(page, 'columns');
    const input = page.locator('os-gantt .b-cell-editor:not(.b-hidden) input');
    for (const [key, text, value] of [
      ['name', 'Words', 'Words'],
      ['cost', '77', 77],
    ] as const) {
      const before = (await events(page)).length;
      await cell(page, 'texts', key).dblclick();
      await expect(input.first()).toBeFocused();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type(text);
      // Enter's answer takes Bryntum a moment; the page's question comes before it.
      await input.first().evaluate((field) => {
        const key = { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, composed: true, cancelable: true };
        field.dispatchEvent(new KeyboardEvent('keydown', key));
        window.page.gantt.finishEditing();
      });
      await expect(input).toHaveCount(0);
      await still(page);
      expect((await events(page)).slice(before), key).toEqual([{ name: 'edit', id: 'texts', key, value }]);
    }
  });

  test('is forgotten once it is out of the page', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'only its tools can count what is still there');
    await open(page, 'columns');
    await page.evaluate(async () => {
      const { gantt, plan } = window.page;
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      for (let n = 0; n < 20; n++) {
        const made = document.createElement('os-gantt');
        made.today = plan.today;
        made.columns = gantt.columns;
        made.tasks = plan.tasks;
        made.links = plan.links;
        made.periods = plan.periods;
        gantt.before(made);
        await wait(80);
        // Used as people do, each in another way, and some taken out in the middle of it.
        const at = made.shadowRoot?.querySelector('.b-grid-row[data-id="texts"] [data-column="osg-name"]');
        const press = (type: string) => at?.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true }));
        if (n % 4 === 1) press('dblclick');
        if (n % 4 === 2) made.focusTask('texts');
        if (n % 4 === 3) made.scrollByPage(1);
        if (n % 5 === 0) made.fixedOrder = true;
        if (n % 5 === 1) made.locale = 'de'; // another widget
        if (n % 2) await wait(60);
        made.remove();
        if (n % 7 === 0) {
          gantt.before(made); // put back, and out again
          await wait(40);
          made.remove();
        }
      }
      await wait(1500); // a widget that is still at something goes a second later
    });
    const tools = await page.context().newCDPSession(page);
    const count = async () => {
      await tools.send('HeapProfiler.collectGarbage');
      const { result } = await tools.send('Runtime.evaluate', {
        expression: 'customElements.get("os-gantt").prototype',
      });
      const { objects } = await tools.send('Runtime.queryObjects', { prototypeObjectId: result.objectId ?? '' });
      const { result: found } = await tools.send('Runtime.callFunctionOn', {
        objectId: objects.objectId ?? '',
        functionDeclaration: 'function () { return this.length; }',
        returnByValue: true,
      });
      for (const { objectId } of [result, objects])
        if (objectId) await tools.send('Runtime.releaseObject', { objectId });
      return found.value as number;
    };
    // The page's own one, and at most the one that Bryntum remembers the last key or press of.
    await expect.poll(count).toBeLessThanOrEqual(2);
    // And the one that stays is as it was: arrows go from cell to cell.
    await cell(page, 'texts', 'name').click();
    await page.keyboard.press('ArrowDown');
    await expect(cell(page, 'tests', 'name')).toBeFocused();
  });

  test('has its keys again when it is put back', async ({ page }) => {
    await open(page, 'columns');
    for (let n = 0; n < 2; n++) {
      await page.evaluate(async () => {
        const { gantt } = window.page;
        gantt.remove();
        await new Promise((resolve) => setTimeout(resolve, 50));
        document.body.append(gantt);
      });
      await cell(page, 'texts', 'name').click();
      await page.keyboard.press('ArrowDown');
      await expect(cell(page, 'tests', 'name')).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      const input = page.locator('os-gantt .b-cell-editor:not(.b-hidden) input');
      await expect(input).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(input).toHaveCount(0);
    }
  });

  test('two charts, one dark and in times, don’t touch each other', async ({ page }) => {
    await open(page, 'two');
    const second = page.locator('os-gantt').nth(1);
    await expect(second.locator('.b-gantt-task-wrap[data-task-id="doors"]')).toBeVisible();
    const from = await grab(page, 'texts');
    await pull(page, from, [from[0] + 3 * (await dayWidth(page)), from[1]]);
    await expect.poll(() => last(page)).toEqual({ name: 'place', id: 'texts', start: '2027-02-21' });
    const ground = (at: Locator) => at.evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(await ground(second)).toBe('rgb(26, 26, 26)');
    expect(await ground(page.locator('os-gantt').first())).toBe('rgba(0, 0, 0, 0)');
  });

  test('tells everything in colors that can be read, in light and dark', async ({ page }) => {
    for (const theme of ['light', 'dark']) {
      await open(page, `theme=${theme}&critical&periods&columns`);
      await page.evaluate(() => {
        const { gantt, plan } = window.page;
        gantt.apply({
          tasks: plan.tasks.filter(({ id }) => id === 'build').map((task) => ({ ...task, dimmed: true })),
        });
      });
      await expect(bar(page, 'build')).toHaveClass(/osg-dimmed/);
      // Also the edges of periods whose color is nearly that of the page, or of the text.
      await page.evaluate(() => {
        const { gantt, plan } = window.page;
        const [, fair] = plan.periods;
        const colors = ['#ffffff', '#fffde7', '#eceff1', '#9e9e9e', '#37474f', '#1a1a1a', '#000000'];
        if (fair) gantt.periods = [...plan.periods, ...colors.map((color) => ({ ...fair, id: color, color }))];
      });
      await expect(page.locator('os-gantt .osg-period')).toHaveCount(9);
      const poor = await page.evaluate(() => {
        const root = window.page.gantt.shadowRoot as ShadowRoot;
        const canvas = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
        if (!canvas) return ['no canvas'];
        /** The color one sees: those of the elements around it, painted one on the other. */
        const seen = (colors: string[]) => {
          canvas.fillStyle = getComputedStyle(document.body).backgroundColor;
          canvas.fillRect(0, 0, 1, 1);
          for (const color of colors) {
            canvas.fillStyle = color;
            canvas.fillRect(0, 0, 1, 1);
          }
          const [r = 0, g = 0, b = 0] = [...canvas.getImageData(0, 0, 1, 1).data].map((value) => {
            const part = value / 255;
            return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const grounds = (element: Element | null): string[] =>
          element ? [...grounds(element.parentElement), getComputedStyle(element).backgroundColor] : [];
        const contrast = (color: string, under: string[]) => {
          const [one, other] = [seen([...under, color]), seen(under)];
          return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05);
        };
        const found: string[] = [];
        const texts = '.osg-mark, .osg-name, .osg-cell, .osg-add, .osg-today-label, .osg-period-name > *';
        for (const text of root.querySelectorAll(texts)) {
          const value = contrast(getComputedStyle(text).color, grounds(text));
          if (value < 4.5) found.push(`${text.className} ${text.textContent}: ${value.toFixed(1)}`);
        }
        const axis = grounds(root.querySelector('.osg-overlay'));
        const marks: [string, 'borderInlineStartColor' | 'stroke'][] = [
          ['.b-gantt-task:not(.b-milestone)', 'borderInlineStartColor'],
          ['.osg-deadline, .osg-today, .osg-period', 'borderInlineStartColor'],
          ['.b-sch-dependency:not(.b-click-area)', 'stroke'],
        ];
        for (const [selector, property] of marks) {
          for (const mark of root.querySelectorAll(selector)) {
            const period = (mark as HTMLElement).dataset.period;
            // A period's edge has the rows at one side and the period's own ground at the other.
            for (const under of period ? [axis, grounds(mark)] : [axis]) {
              const value = contrast(getComputedStyle(mark)[property], under);
              if (value < 3) found.push(`${mark.getAttribute('class')} ${period ?? ''}: ${value.toFixed(1)}`);
            }
          }
        }
        const few = Object.entries({ '.osg-mark': 6, '.osg-period': 2, '.osg-cell-dimmed': 3 }).filter(
          ([selector, least]) => root.querySelectorAll(selector).length < least,
        );
        return few.length > 0 ? [`too few: ${few}`] : found;
      });
      expect(poor, theme).toEqual([]);
    }
  });

  test('stands beside an <os-timeline>, on the same Bryntum', async ({ page }) => {
    // No server for the timeline here: it says so, which is enough to have its own chart and styles on the page.
    await page.route('**/scheduler/**', (route) => route.fulfill({ status: 503, json: {} }));
    const styles = () =>
      bar(page, 'texts')
        .locator('.b-gantt-task')
        .evaluate((element) => {
          const { backgroundColor, borderRadius, height } = getComputedStyle(element);
          return { backgroundColor, borderRadius, height };
        });
    await open(page);
    const alone = await styles();
    await open(page, 'timeline');
    await page.waitForFunction(() => document.querySelector('os-timeline')?.shadowRoot?.childElementCount);
    expect(await styles()).toEqual(alone);
    const from = await grab(page, 'texts');
    await pull(page, from, [from[0] + 3 * (await dayWidth(page)), from[1]]);
    await expect.poll(() => last(page)).toEqual({ name: 'place', id: 'texts', start: '2027-02-21' });
    await expect(live(page)).toHaveText(span('Texts: 21–27 Feb 2027'));
    // What the browser says about the 503 isn't ours.
    faults.splice(0, faults.length, ...faults.filter((fault) => !fault.includes('503')));
  });

  test('speaks German, and is usable at 360 pixels', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 700 });
    await open(page, 'locale=de&critical');
    await expect(page.locator('os-gantt .osg-add')).toHaveText('Aufgabe hinzufügen');
    await expect(bar(page, 'screens').locator('.osg-mark-critical')).toHaveText('Kritisch');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
    expect((await box(page.locator('os-gantt .b-grid-sub-grid-locked').first())).width).toBeLessThan(170);
  });

  test('takes 300 changes of 1,000 tasks, each to its place', async ({ page }) => {
    await open(page, 'plan=big');
    await page.evaluate(async () => {
      const { gantt, plan } = window.page;
      const moved = plan.tasks.slice(0, 300).map((task) => {
        const on = (text: string | null) =>
          text && new Date(Date.parse(text) + 3 * 86_400_000).toISOString().slice(0, 10);
        return { ...task, start: on(task.start), end: on(task.end) };
      });
      gantt.apply({ tasks: moved });
      for (const task of moved) plan.tasks[plan.tasks.findIndex((one) => one.id === task.id)] = task;
    });
    await still(page);
    const wrong = await page.evaluate(() => {
      const { gantt, plan } = window.page;
      const bars = [...(gantt.shadowRoot?.querySelectorAll<HTMLElement>('.b-gantt-task-wrap') ?? [])].flatMap(
        (wrap) => {
          const task = plan.tasks.find((one) => one.id === wrap.dataset.taskId);
          const at = wrap.getBoundingClientRect();
          return task?.start && !task.milestone ? [{ task, left: at.left, width: at.width }] : [];
        },
      );
      const [first] = bars;
      if (!first || bars.length < 5) return ['too few bars'];
      const days = (from: string | null, to: string | null) =>
        (Date.parse(to ?? '') - Date.parse(from ?? '')) / 86_400_000;
      const scale = first.width / days(first.task.start, first.task.end);
      return bars
        .filter(
          ({ task, left, width }) =>
            Math.abs(left - first.left - days(first.task.start, task.start) * scale) > 2 ||
            Math.abs(width - days(task.start, task.end) * scale) > 2,
        )
        .map(({ task }) => task.id);
    });
    expect(wrong).toEqual([]);
  });
});
