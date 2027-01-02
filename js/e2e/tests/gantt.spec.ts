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

test.beforeEach(({ page }) => {
  faults.length = 0;
  page.on('pageerror', (error) => faults.push(String(error)));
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

/** How wide a day is now: a task of 10 days shows it. */
async function dayWidth(page: Page): Promise<number> {
  return (await box(bar(page, 'screens'))).width / 10;
}

const grab = async (page: Page, id: string): Promise<[number, number]> => {
  const at = await box(bar(page, id));
  return [at.x + at.width / 2, at.middle];
};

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
      await bar(page, 'concept').hover();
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
      }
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

  test('hears the keys that are pressed while rows change, and an editor that opens then is whole', async ({
    page,
  }) => {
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
    expect(await keysMeanwhile(['d', 'Enter', 'x'])).toBe(true);
    await expect(editor).toHaveCount(0);
    await expect.poll(() => last(page)).toEqual({ name: 'edit', id: 'texts', key: 'name', value: 'Abcd' });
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
    await bar(page, 'tests').hover();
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

  test('what is typed while another row is being drawn is all there', async ({ page }) => {
    await open(page, 'columns');
    await cell(page, 'osg-add-a-task', 'name').click();
    await page.evaluate(() => {
      const { gantt } = window.page;
      const root = gantt.shadowRoot as ShadowRoot;
      // It hears of the new row before the chart goes on: the moment when no editor may open yet.
      const drawn = new MutationObserver(() => {
        if (!root.querySelector('.b-grid-row[data-id="paint"]')) return;
        drawn.disconnect();
        for (const key of ['C', 'l', 'e', 'a', 'n', 'Enter']) {
          root.activeElement?.dispatchEvent(
            new KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true }),
          );
        }
      });
      drawn.observe(root, { subtree: true, childList: true, attributes: true });
      const task = gantt.tasks.find((one) => one.id === 'live');
      gantt.apply({ tasks: [{ ...task, id: 'paint', name: 'Paint' } as (typeof gantt.tasks)[number]] });
    });
    await expect(page.locator('os-gantt .b-grid-row', { hasText: 'Clean' })).toBeVisible();
    await expect(row(page, 'paint')).toContainText('Paint');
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

test.describe('on a page', () => {
  test('a finger scrolls and taps, and drags nothing', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'only Chromium’s protocol sends real touches');
    await open(page);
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
    expect(await events(page)).toEqual([]);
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
    await bar(page, 'concept').hover();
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
      await open(page, `theme=${theme}&critical`);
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
        for (const text of root.querySelectorAll('.osg-mark, .osg-name, .osg-cell, .osg-add, .osg-today-label')) {
          const value = contrast(getComputedStyle(text).color, grounds(text));
          if (value < 4.5) found.push(`${text.className} ${text.textContent}: ${value.toFixed(1)}`);
        }
        const axis = grounds(root.querySelector('.osg-overlay'));
        const marks: [string, 'borderInlineStartColor' | 'stroke'][] = [
          ['.b-gantt-task:not(.b-milestone)', 'borderInlineStartColor'],
          ['.osg-deadline, .osg-today', 'borderInlineStartColor'],
          ['.b-sch-dependency:not(.b-click-area)', 'stroke'],
        ];
        for (const [selector, property] of marks) {
          for (const mark of root.querySelectorAll(selector)) {
            const value = contrast(getComputedStyle(mark)[property], axis);
            if (value < 3) found.push(`${mark.getAttribute('class')}: ${value.toFixed(1)}`);
          }
        }
        return root.querySelectorAll('.osg-mark').length < 6 ? ['too few marks'] : found;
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
