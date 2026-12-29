/**
 * The utilization strip in `<os-timeline>` (M5 spec §13, §14; done-when 14). The demo turns it on in Projects. The
 * sample's week 1 holds Alice on two projects at 60 % each from Wednesday to Friday (120 %), and Bob at 50 % with a
 * sick day on Thursday. In week 2 Alice is on vacation, and Bob takes Christmas Eve off (Christmas Day is a holiday).
 * The people work Monday to Friday, 9:00 to 17:00, in Berlin.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  bar,
  booking,
  box,
  center,
  closeWindows,
  create,
  NEXT_WEEK,
  newWindow,
  open,
  PROJECTS_ROWS,
  requestsTo,
  row,
  rowBars,
  showWorkspace,
  stripCell,
  THIS_WEEK,
  treeRows,
} from './helpers';

/** A quiet week far from the sample's, for the bookings the tests make. */
const QUIET_WEEK = 'locale=en&view=week&date=2027-02-22';

test.afterEach(closeWindows);

/** Bryntum's schedule tooltip, where the strip's hover text shows (docs/bryntum.md). */
function hoverText(page: Page): Locator {
  return page.locator('os-timeline .b-sch-schedule-tip');
}

async function hover(page: Page, target: Locator): Promise<void> {
  const { x, y } = await center(target);
  await page.mouse.move(x - 4, y);
  await page.mouse.move(x, y);
}

async function showProjects(page: Page, query: string): Promise<void> {
  await open(page, query);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  await expect((await row(page, 'Alice')).locator('.os-utilization .os-u').first()).toBeVisible();
}

/** Bob's whole-day allocation, at the type's default of 50 %, on a day of February 2027 (Berlin is UTC+1). */
function bobsAllocation(day: number) {
  return {
    workspace: 'Projects',
    type: 'Allocation',
    resource: 'Bob',
    start: `2027-02-${String(day - 1).padStart(2, '0')}T23:00:00Z`,
    end: `2027-02-${String(day).padStart(2, '0')}T23:00:00Z`,
    description: `Utilization ${day}`,
  };
}

test('done-when 14: Alice reads 60 % on Monday and Tuesday, then 120 % in red, with the numbers on hover', async ({
  page,
}) => {
  await showProjects(page, THIS_WEEK);
  for (const day of ['2026-12-14', '2026-12-15']) {
    await expect(await stripCell(page, 'Alice', day)).toHaveClass(/os-u-calm/);
    await expect(await stripCell(page, 'Alice', day)).toHaveText('60%');
  }
  for (const day of ['2026-12-16', '2026-12-17', '2026-12-18']) {
    await expect(await stripCell(page, 'Alice', day)).toHaveClass(/os-u-over/);
    await expect(await stripCell(page, 'Alice', day)).toHaveText('120%');
  }
  await expect(await stripCell(page, 'Alice', '2026-12-19')).toHaveCount(0); // a Saturday: off, nothing drawn
  await hover(page, await stripCell(page, 'Alice', '2026-12-16'));
  await expect(hoverText(page)).toContainText('Alice, Wed, Dec 16: 120 of 100 % booked (120%)');
});

test('a screen reader reaches each cell by its row, period and percentage, in both languages and in the year', async ({
  page,
}) => {
  /** The names of the images in the browser's accessibility tree: what assistive technology is given. */
  const session = await page.context().newCDPSession(page);
  const images = async () => {
    const { nodes } = await session.send('Accessibility.getFullAXTree');
    return nodes
      .filter((node) => !node.ignored && node.role?.value === 'image')
      .map((node) => String(node.name?.value));
  };
  await showProjects(page, THIS_WEEK);
  await expect
    .poll(images)
    .toEqual(
      expect.arrayContaining([
        'Alice, Tue, Dec 15: 60% booked',
        'Alice, Wed, Dec 16: 120% booked, over capacity',
        'Bob, Thu, Dec 17: Away',
        'Engineering, Wed, Dec 16: 85% booked',
      ]),
    );
  await page.locator('#locale').selectOption('de');
  await expect
    .poll(images)
    .toEqual(
      expect.arrayContaining(['Alice, Mi., 16. Dez.: 120\u00a0% gebucht, überbucht', 'Bob, Do., 17. Dez.: Abwesend']),
    );
  await page.locator('#locale').selectOption('en');
  // A week is too narrow for its percentage: the name still says it.
  await page.locator('os-timeline [name="view"]').selectOption('year');
  const week = await stripCell(page, 'Bob', '2026-12-13');
  await expect(week).toHaveText('');
  await expect.poll(images).toContain('Bob, week 50: 50% booked');
});

test('full and over read without colour: a line at the top, and one more at the bottom', async ({ page }) => {
  /** The lines a cell draws over its colour, at its top and bottom. */
  const lines = (cell: Locator) =>
    cell.evaluate((node) => {
      const style = getComputedStyle(node, '::after');
      const drawn = { top: style.borderTopWidth, bottom: style.borderBottomWidth };
      if (style.content === 'none') return [];
      return Object.entries(drawn).flatMap(([side, width]) => (width === '2px' ? [side] : []));
    });
  await showProjects(page, THIS_WEEK);
  for (const theme of ['light', 'dark']) {
    await page.locator('os-timeline').evaluate((node, value) => node.setAttribute('theme', value), theme);
    await page.locator('os-timeline [name="view"]').selectOption('week');
    await expect.poll(async () => lines(await stripCell(page, 'Engineering', '2026-12-14'))).toEqual([]); // calm
    await expect.poll(async () => lines(await stripCell(page, 'Engineering', '2026-12-16'))).toEqual(['top']); // full
    await expect.poll(async () => lines(await stripCell(page, 'Engineering', '2026-12-17'))).toEqual(['top', 'bottom']); // over
    await page.locator('os-timeline [name="view"]').selectOption('year');
    const week = await stripCell(page, 'Alice', '2026-12-13');
    await expect(week).toHaveAttribute('data-ratio', '0.96');
    await expect.poll(async () => lines(await stripCell(page, 'Alice', '2026-12-13'))).toEqual(['top']);
  }
});

test('an over-booked cell keeps its bottom line where part of it is tentative', async ({ page }) => {
  await showProjects(page, THIS_WEEK);
  // Two cells of our own in the timeline's shadow root, with its styles: the strip's are drawn anew as it loads.
  await page.locator('os-timeline').evaluate((element) => {
    const cell = (left: number, band: string) =>
      `<div class="os-u os-u-over" style="position:fixed;z-index:99999;left:${left}px;top:20px;width:40px;height:14px;inset-block-end:auto">${band}</div>`;
    const cells = cell(20, '') + cell(80, '<div class="os-u-tentative" style="height:57%"></div>');
    element.shadowRoot?.querySelector('.os-root')?.insertAdjacentHTML('beforeend', cells);
  });
  const shot = (await page.screenshot({ clip: { x: 20, y: 20, width: 100, height: 14 } })).toString('base64');
  /** The colours, left without and right with a tentative part, at a height from the cells' top. */
  const at = (y: number) =>
    page.evaluate(
      async ([data, row]) => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
        context?.drawImage(image, 0, 0);
        return [20, 80].map((x) => [...(context?.getImageData(x, row, 1, 1).data ?? [])].join());
      },
      [shot, y] as const,
    );
  const [plain, line] = await at(13);
  expect(line).toBe(plain);
  const [colour, band] = await at(9);
  expect(band).not.toBe(colour); // the band is there, under the line
  expect(plain).not.toBe(colour);
});

test('Bob is away on Christmas Eve, and the year counts his weeks at 50 % over the days he is there', async ({
  page,
}) => {
  await showProjects(page, NEXT_WEEK);
  await expect(await stripCell(page, 'Bob', '2026-12-21')).toHaveText('50%');
  const eve = await stripCell(page, 'Bob', '2026-12-24');
  await expect(eve).toHaveClass(/os-u-away/);
  await expect(eve).toHaveText('');
  await expect(await stripCell(page, 'Bob', '2026-12-25')).toHaveCount(0); // Christmas Day: a holiday, off
  await hover(page, eve);
  await expect(hoverText(page)).toContainText('Bob, Thu, Dec 24: Away');

  // Weeks from Sunday in English. His sick day and his day off leave him at 50 % in both weeks of his allocation.
  await page.locator('os-timeline [name="view"]').selectOption('year');
  for (const sunday of ['2026-12-13', '2026-12-20']) {
    await expect(await stripCell(page, 'Bob', sunday)).toHaveAttribute('data-ratio', '0.5');
  }
  const christmas = await stripCell(page, 'Bob', '2026-12-20');
  await christmas.scrollIntoViewIfNeeded(); // December lies past a narrow element's edge
  await hover(page, christmas);
  await expect(hoverText(page)).toContainText('Bob, week 51: 50 of 100 % booked (50%)');
});

test('Engineering adds up the people it shows: 85 % on Wednesday, and Alice’s 120 % when the filter keeps only her', async ({
  page,
}) => {
  await showProjects(page, THIS_WEEK);
  const engineering = await row(page, 'Engineering');
  const strip = engineering.locator('.os-utilization-group');
  expect((await box(strip)).height).toBeGreaterThan((await box(engineering)).height - 10); // it covers the row
  const wednesday = await stripCell(page, 'Engineering', '2026-12-16');
  await expect(wednesday).toHaveText('85%'); // (9.6 + 4) ÷ 16 hours
  await expect(wednesday).toHaveClass(/os-u-full/);
  await hover(page, wednesday);
  await expect(hoverText(page)).toContainText('Engineering, Wed, Dec 16: 85% booked');

  await page.locator('os-timeline').evaluate((element) => {
    (element as HTMLElement & { filter: unknown }).filter = { text: 'Alice' };
  });
  await expect(treeRows(page)).toHaveText(['Engineering', 'Alice']);
  await expect(await stripCell(page, 'Engineering', '2026-12-16')).toHaveText('120%');
});

test('with the strip, bars give it 8 px of their height and end above it; the toggle and the address follow', async ({
  page,
}) => {
  await showProjects(page, THIS_WEEK);
  // A bar's height is the row's less its margins (10 px above, and 18 px below with the strip or 10 without), however
  // many bars the row stacks; Bryntum keeps 1 px more below.
  const redesign = await bar(page, await booking(page, 'Projects', 'Website redesign'), 'Chris');
  const height = async () => Math.round((await box(redesign)).height);
  const withStrip = await height();
  const strip = (await row(page, 'Chris')).locator('.os-utilization');
  const [stripBox, barBox] = [await box(strip), await box(redesign)];
  expect(stripBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height); // the strip lies under the bar
  expect(stripBox.height).toBe(14);

  const toggle = page.locator('os-timeline [name="utilization"]');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(height).toBe(withStrip + 8);
  await expect(strip).toHaveCount(0);
  await expect(page).toHaveURL(/[?&]utilization=off/);
  await toggle.click();
  await expect.poll(height).toBe(withStrip);
  await expect(page).toHaveURL(/[?&]utilization=on/);
});

test('in a text twice as large the strip is higher, and its percentages as large as a day allows', async ({ page }) => {
  await showProjects(page, `${THIS_WEEK}&view=month`);
  const chris = await row(page, 'Chris');
  const strip = chris.locator('.os-utilization');
  /** The strip's height, the size its texts have, whether each is whole, and what is free between a bar and it. */
  const look = async () => {
    const texts = await strip.locator('.os-u').evaluateAll((cells) =>
      cells
        .filter((cell) => cell.textContent)
        .map((cell) => {
          const range = document.createRange();
          range.selectNodeContents(cell);
          const [text, own] = [range.getBoundingClientRect(), cell.getBoundingClientRect()];
          const whole = text.left >= own.left && text.right <= own.right && text.height <= own.height + 1;
          return { size: Number.parseFloat(getComputedStyle(cell).fontSize), whole };
        }),
    );
    expect(texts.length).toBeGreaterThan(3);
    const bars = await Promise.all((await (await rowBars(page, 'Chris')).all()).map((one) => box(one)));
    const free = (await box(strip)).y - Math.max(...bars.map((one) => one.y + one.height));
    return {
      height: Math.round((await box(strip)).height),
      sizes: [...new Set(texts.map(({ size }) => size))],
      whole: texts.every(({ whole }) => whole),
      free: free >= 0,
    };
  };
  await expect(strip).toBeVisible();
  const usual = { height: 14, sizes: [10], whole: true, free: true };
  await expect.poll(look).toEqual(usual);
  await page.addStyleTag({ content: 'os-timeline { font-size: 28px; }' });
  await expect.poll(async () => (await look()).height).toBe(25);
  const larger = await look();
  expect(larger).toMatchObject({ whole: true, free: true });
  expect(larger.sizes).toHaveLength(1);
  expect(larger.sizes[0]).toBeGreaterThan(11.5);
  // A week's days are wide enough for all of it.
  await page.locator('os-timeline [name="view"]').selectOption('week');
  await expect.poll(async () => (await look()).sizes).toEqual([17.5]);
  await page.addStyleTag({ content: 'os-timeline { font-size: 16px; }' });
  await expect.poll(look).toEqual(usual);
});

test('a change made elsewhere shows within 2 s, and a burst of three is read once', async ({ page, browser }) => {
  await showProjects(page, QUIET_WEEK);
  await expect(await stripCell(page, 'Bob', '2027-02-22')).toHaveText('0%');
  const reads = requestsTo(page.context(), '/utilization');
  const other = await newWindow(browser, 'Alice', QUIET_WEEK);
  await Promise.all([22, 23, 24].map((day) => create(other, bobsAllocation(day))));
  for (const day of ['2027-02-22', '2027-02-23', '2027-02-24']) {
    await expect(await stripCell(page, 'Bob', day)).toHaveText('50%', { timeout: 2000 });
  }
  await page.waitForTimeout(1000); // a second read would have gone by now
  expect(reads.sent).toBe(1);
});

test('the year’s read answers within 2 s with the demo’s data', async ({ page }) => {
  await showProjects(page, THIS_WEEK);
  const answered = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/utilization') && url.searchParams.get('step') === 'week';
  });
  await page.locator('os-timeline [name="view"]').selectOption('year');
  const response = await answered;
  expect(response.status()).toBe(200);
  expect(response.request().timing().responseEnd).toBeLessThan(2000);
});

test('a view change reads the strip once, for the window the bars were loaded for', async ({ page }) => {
  const reads = requestsTo(page.context(), '/utilization');
  const loads = requestsTo(page.context(), '/timeline');
  await showProjects(page, THIS_WEEK);
  await expect.poll(() => reads.open).toBe(0);
  const before = reads.sent;
  await page.locator('os-timeline [name="view"]').selectOption('month');
  await expect(await stripCell(page, 'Alice', '2026-12-16')).toHaveAttribute('data-ratio', '1.2');
  await page.waitForTimeout(1_000); // nothing more comes
  expect(reads.sent - before).toBe(1);
  const [read, load] = [reads.urls.at(-1), loads.urls.at(-1)];
  expect([read?.searchParams.get('from'), read?.searchParams.get('to')]).toEqual([
    load?.searchParams.get('from'),
    load?.searchParams.get('to'),
  ]);
});

test('west of the workspace’s zone, each cell keeps its own day, in its hover and in the year’s weeks', async ({
  page,
}) => {
  await showProjects(page, `${THIS_WEEK}&zone=America/New_York`);
  // Berlin's days, shown from 6 PM the evening before.
  const tuesday = await stripCell(page, 'Alice', '2026-12-15');
  const wednesday = await stripCell(page, 'Alice', '2026-12-16');
  await expect(tuesday).toHaveText('60%');
  await expect(wednesday).toHaveText('120%');
  const at = async (cell: Locator, share: number) => {
    const found = await box(cell);
    await page.mouse.move(found.x + found.width * share, found.y + found.height / 2);
  };
  await at(tuesday, 0.8);
  await expect(hoverText(page)).toContainText('Alice, Tue, Dec 15: 60 of 100 % booked (60%)');
  // Into Wednesday's cell, where it's still Tuesday evening in New York: the tip follows the cell.
  await at(wednesday, 0.1);
  await expect(hoverText(page)).toContainText('Alice, Wed, Dec 16: 120 of 100 % booked (120%)');

  await page.locator('os-timeline [name="view"]').selectOption('year');
  const christmas = await stripCell(page, 'Bob', '2026-12-20');
  await expect(christmas).toHaveAttribute('data-ratio', '0.5');
  await christmas.scrollIntoViewIfNeeded();
  await hover(page, christmas);
  await expect(hoverText(page)).toContainText('Bob, week 51: 50 of 100 % booked (50%)');
});

test('a failed read is tried again after 3 s; when that fails too, the strip goes and the page hears os-error', async ({
  page,
}) => {
  await showProjects(page, THIS_WEEK);
  await page.evaluate(() => {
    const heard: unknown[] = [];
    (window as unknown as { errors: unknown[] }).errors = heard;
    document.addEventListener('os-error', (event) => heard.push((event as CustomEvent).detail));
  });
  let refuse = 1;
  await page.route(
    (url) => url.pathname.endsWith('/utilization'),
    (route) => (refuse-- > 0 ? route.abort() : route.continue()),
  );
  const toggle = page.locator('os-timeline [name="utilization"]');
  const monday = await stripCell(page, 'Alice', '2026-12-14');
  await toggle.click();
  await toggle.click(); // the read fails; the second try answers
  await expect(monday).toHaveText('60%', { timeout: 6_000 });
  expect(await page.evaluate(() => (window as unknown as { errors: unknown[] }).errors)).toEqual([]);

  refuse = 2;
  await toggle.click();
  await toggle.click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { errors: unknown[] }).errors.length), { timeout: 8_000 })
    .toBe(1);
  await expect(page.locator('os-timeline .os-utilization')).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
});
