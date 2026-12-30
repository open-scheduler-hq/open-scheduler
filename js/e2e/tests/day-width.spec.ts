/**
 * `<os-timeline>` in a week whose days are wide (`--os-day-width`), as Equipment & rooms shows its rooms: an hour can
 * be taken, moved, made longer and drawn, and the week opens on today, or on the day it's asked for, on a phone too,
 * whose rows have less room than one such day. A bar too narrow for its name says it to the pointer and the keyboard.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  type Booking,
  bar,
  booked,
  box,
  create,
  drag,
  dressedFrom,
  nextWrite,
  onScreen,
  open,
  showsAllOf,
  stillCenter,
  treeRows,
} from './helpers';

const WIDE = { '--os-day-width': '288px', '--os-bar-reach': '24px' };
const HOUR = 12;
const RESOURCE = 'Microscope 1';
const PHONE = { width: 390, height: 844 };
const TURNED = { width: 844, height: 390 };

const axis = (page: Page) => page.locator('os-timeline .b-grid-sub-grid-normal');
const control = (page: Page, name: string) => page.locator(`os-timeline [name="${name}"]`);

/** The first moment on screen, once the view stands still. */
async function opensOn(page: Page, first: string): Promise<void> {
  await expect.poll(async () => (await onScreen(page))[0]).toBe(first);
  await page.waitForTimeout(600);
  expect((await onScreen(page))[0]).toBe(first);
}

test('an hour of a wide week is moved, made longer and drawn by the hour', async ({ page }) => {
  await dressedFrom(page, WIDE);
  await open(page, 'locale=en&view=week&date=2027-01-12');
  const made = await create(page, {
    workspace: 'Lab equipment',
    type: 'Maintenance',
    resource: RESOURCE,
    start: '2027-01-12T09:00:00Z',
    end: '2027-01-12T10:00:00Z',
    description: 'An hour',
  });
  await page.reload();
  const target = await bar(page, made, RESOURCE);
  await expect(target).toBeVisible();
  expect((await box(target)).width).toBeCloseTo(HOUR, 1);
  const patched = async (change: () => Promise<void>): Promise<string[]> => {
    const written = nextWrite(page, 'PATCH');
    await change();
    const { start, end } = (await (await written).json()) as Booking;
    return [start, end].map((at) => new Date(at).toISOString().slice(0, 16));
  };
  try {
    const from = await stillCenter(page, target);
    expect(await patched(() => drag(page, from, { x: from.x + 2 * HOUR, y: from.y }))).toEqual([
      '2027-01-12T11:00',
      '2027-01-12T12:00',
    ]);
    const { y } = await stillCenter(page, target);
    const { x, width } = await box(target);
    const end = { x: x + width - 1, y };
    expect(await patched(() => drag(page, end, { x: end.x + 3 * HOUR, y }))).toEqual([
      '2027-01-12T11:00',
      '2027-01-12T15:00',
    ]);
    // Drawn from an hour after its end on, for two hours.
    await stillCenter(page, target);
    const after = (await box(target)).x + 5 * HOUR;
    await page.evaluate(() => {
      document.addEventListener('os-new-booking', (event) => {
        const { start, end } = (event as CustomEvent<{ start: Date; end: Date }>).detail;
        Object.assign(window, { drawn: [start, end].map((at) => at.toISOString().slice(0, 16)) });
      });
    });
    await drag(page, { x: after, y }, { x: after + 2 * HOUR, y });
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { drawn?: string[] }).drawn))
      .toEqual(['2027-01-12T16:00', '2027-01-12T18:00']);
  } finally {
    expect((await page.request.delete(`/scheduler/v1/bookings/${made.id}`)).status()).toBe(204);
  }
});

test('a wide week opens on today and the days after it, or on the day it’s asked for, and scrolls to the rest', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-18T10:00:00Z')); // a Friday
  await dressedFrom(page, WIDE);
  await open(page, 'locale=en&view=week');
  await showsAllOf(page, '2026-12-18');
  await opensOn(page, '2026-12-18 00:00'); // three days fit
  await control(page, 'forward').click();
  await opensOn(page, '2026-12-20 00:00');
  await control(page, 'back').click();
  await opensOn(page, '2026-12-13 00:00');
  await control(page, 'today').click();
  await opensOn(page, '2026-12-18 00:00');
  await page.goto('/?locale=en&view=week&date=2026-12-24');
  await expect(treeRows(page).first()).toBeVisible();
  await showsAllOf(page, '2026-12-24');
  await opensOn(page, '2026-12-24 00:00');
  // The rest of the week, and the next, are a scroll away.
  await axis(page).evaluate((node) => {
    node.scrollLeft += 4 * 288;
  });
  await opensOn(page, '2026-12-28 00:00');
  // The user scrolled on: another width leaves them there.
  await page.setViewportSize({ width: 1000, height: 800 });
  await opensOn(page, '2026-12-28 00:00');
});

test('on a phone, whose rows have less room than a day, a wide week opens on today and keeps it as it’s turned', async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await page.clock.setFixedTime(new Date('2026-12-18T10:00:00Z'));
  await dressedFrom(page, WIDE);
  await open(page, 'locale=en&view=week');
  expect((await box(axis(page))).width).toBeLessThan(288);
  await opensOn(page, '2026-12-18 00:00');
  await page.setViewportSize(TURNED);
  await showsAllOf(page, '2026-12-18');
  await page.setViewportSize(PHONE);
  await opensOn(page, '2026-12-18 00:00');
  await page.goto('/?locale=en&view=week&date=2026-12-24');
  await expect(treeRows(page).first()).toBeVisible();
  await opensOn(page, '2026-12-24 00:00');
  // Scrolled on by two days, it stays there.
  await axis(page).evaluate((node) => {
    node.scrollLeft += 2 * 288;
  });
  await opensOn(page, '2026-12-26 00:00');
  await page.setViewportSize(TURNED);
  await opensOn(page, '2026-12-26 00:00');
});

/** The bar a key went to last, by the last digit of its booking's id. */
const focused = (page: Page) =>
  page
    .locator('os-timeline')
    .evaluate((element) => (element.shadowRoot?.activeElement as HTMLElement | null)?.dataset.eventId?.slice(-1));

test('a bar too narrow for its name says it under the pointer and once a key goes to it', async ({ page }) => {
  await booked(page, [
    ['2026-12-15T09:00:00Z', '2026-12-15T10:00:00Z'],
    ['2026-12-16T09:00:00Z', '2026-12-16T09:30:00Z'],
  ]);
  await dressedFrom(page, WIDE);
  await open(page, 'locale=en&view=week&date=2026-12-15');
  const at = (index: number): Locator => page.locator(`os-timeline .b-sch-event-wrap[data-event-id$="${index}"]`);
  const tip = page.locator('os-timeline .b-sch-event-tooltip');
  const { x, y } = await stillCenter(page, at(0));
  await expect(tip).toHaveCount(0);
  const says = async (index: number, day: string) => {
    await expect(tip).toContainText((await at(index).locator('.os-bar-name').textContent()) || 'no name');
    await expect(tip).toContainText(day);
  };
  await page.mouse.move(x + 9, y); // beside the bar, on its own ground
  await says(0, 'Dec 15, 2026, 10:00');
  await page.mouse.move(5, 5);
  await expect(tip).toBeHidden();
  // Down the names to the row, then Right goes to its first booking, and from there to the next.
  const row = await at(0).getAttribute('data-resource-id');
  await page.locator('os-timeline .b-grid-header').first().focus();
  await expect(async () => {
    await page.keyboard.press('ArrowDown');
    expect(await page.locator('os-timeline .b-grid-row:has(.b-tree-cell:focus)').getAttribute('data-id')).toBe(row);
  }).toPass({ intervals: [100], timeout: 10_000 });
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => focused(page)).toBe('0');
  await says(0, 'Dec 15, 2026, 10:00');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => focused(page)).toBe('1');
  await says(1, 'Dec 16, 2026, 10:00');
  await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
});

test('bars of one length look alike wherever they are, those as wide as the pointer’s reach too', async ({ page }) => {
  // Two hours each, 24 px: where a bar starts, its width comes out a millionth of a pixel more or less.
  const days = [14, 15, 16, 17, 18];
  const starts = days.flatMap((day) => [7, 11, 15].map((hour) => Date.UTC(2026, 11, day, hour)));
  const iso = (time: number) => new Date(time).toISOString();
  await booked(
    page,
    starts.map((start) => [iso(start), iso(start + 2 * 3_600_000)] as const),
  );
  await dressedFrom(page, WIDE);
  await page.setViewportSize({ width: 2400, height: 800 });
  await open(page, 'locale=en&view=week&date=2026-12-14');
  const bars = page.locator('os-timeline .b-sch-event-wrap:not(.b-released)');
  await expect(bars).toHaveCount(starts.length);
  await page.waitForTimeout(600); // the view stands still
  const drawn = await bars.evaluateAll((found) =>
    found.map((bar) => `${Math.round(bar.getBoundingClientRect().width)} ${bar.classList.contains('os-slim')}`),
  );
  expect([...new Set(drawn)]).toEqual(['24 true']);
});

/** The days on screen, and how wide one is. */
async function days(page: Page): Promise<[from: string, to: string, wide: number]> {
  const [from, to] = await onScreen(page);
  const wide = await page
    .locator('os-timeline .b-sch-header-row:last-of-type .b-sch-header-time-axis-cell')
    .first()
    .evaluate((cell) => cell.getBoundingClientRect().width);
  return [from.slice(0, 10), to.slice(0, 10), Math.round(wide)];
}

const settles = (page: Page) => page.waitForTimeout(600);

async function resized(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 800 });
  await settles(page);
}

test('a week whose seven days nearly fit shows all seven, and as many as before where they don’t', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-18T10:00:00Z'));
  await page.setViewportSize({ width: 2150, height: 800 });
  await dressedFrom(page, WIDE);
  await open(page, 'locale=en&view=week&date=2026-12-24'); // a Thursday
  await opensOn(page, '2026-12-20 00:00');
  const [from, to, wide] = await days(page);
  expect([from, to]).toEqual(['2026-12-20', '2026-12-27']);
  expect(wide).toBeGreaterThanOrEqual(216);
  expect(wide).toBeLessThan(288);
  // As the window gets wider and narrower: the days follow, and the week with them.
  await resized(page, 2050);
  expect((await days(page)).slice(0, 2)).toEqual([from, to]);
  expect((await days(page))[2]).toBeLessThan(wide);
  await resized(page, 2600);
  expect(await days(page)).toEqual([from, '2026-12-28', 288]);
  await resized(page, 1500);
  expect(await days(page)).toEqual(['2026-12-23', '2026-12-27', 288]);
  await resized(page, 2150);
  expect(await days(page)).toEqual([from, to, wide]);
  // Another view and back, another week, today.
  await control(page, 'view').selectOption('month');
  await settles(page);
  await control(page, 'view').selectOption('week');
  await opensOn(page, '2026-12-20 00:00');
  expect(await days(page)).toEqual([from, to, wide]);
  await control(page, 'forward').click();
  await opensOn(page, '2026-12-27 00:00');
  expect(await days(page)).toEqual(['2026-12-27', '2027-01-03', wide]);
  await control(page, 'today').click();
  await opensOn(page, '2026-12-13 00:00');
  // Scrolled on by two days, the user stays there as the days get another width.
  await axis(page).evaluate((node, by) => {
    node.scrollLeft += by;
  }, 2 * wide);
  await opensOn(page, '2026-12-15 00:00');
  await resized(page, 2100);
  expect((await days(page))[0]).toBe('2026-12-15');
  expect((await days(page))[2]).toBeLessThan(wide);
  await resized(page, 1500);
  expect((await days(page)).slice(0, 1)).toEqual(['2026-12-15']);
});

test('weeks on, the days that share the axis keep their width, and a bar stands at its hour', async ({ page }) => {
  await page.setViewportSize({ width: 2150, height: 800 });
  await booked(page, [['2026-12-16T09:00:00Z', '2026-12-16T12:00:00Z']]);
  await dressedFrom(page, WIDE);
  await open(page, 'locale=en&view=week&date=2026-10-08');
  await opensOn(page, '2026-10-04 00:00');
  const [, , wide] = await days(page);
  for (let week = 0; week < 10; week++) {
    await axis(page).evaluate((node, by) => {
      node.scrollLeft += by;
    }, 7 * wide);
    await page.waitForTimeout(100);
  }
  await settles(page);
  const [from, , now] = await days(page);
  expect(from).toBe('2026-12-13');
  expect(now).toBe(wide);
  const target = page.locator('os-timeline .b-sch-event-wrap[data-event-id$="0"]').first();
  await expect(target).toBeVisible();
  const [bar, day] = [
    await box(target),
    await box(page.locator('os-timeline .b-sch-header-time-axis-cell').filter({ hasText: /16$/ })),
  ];
  // To a pixel, the line between two days.
  expect(Math.abs(bar.x - day.x - (10 / 24) * day.width)).toBeLessThan(1.5);
  expect(Math.abs(bar.width - (3 / 24) * day.width)).toBeLessThan(1.5);
});

test('Bryntum’s own days share the axis too', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-18T10:00:00Z'));
  await page.setViewportSize({ width: 930, height: 800 });
  await open(page, 'locale=en&view=week&date=2026-12-24');
  await opensOn(page, '2026-12-20 00:00');
  const [from, to, wide] = await days(page);
  expect([from, to]).toEqual(['2026-12-20', '2026-12-27']);
  expect(wide).toBeLessThan(100);
  expect(wide).toBeGreaterThanOrEqual(75);
});

test('a bar held as the window gets narrower keeps its days until it’s let go; then the week shares the axis', async ({
  page,
}) => {
  await page.setViewportSize({ width: 2600, height: 800 });
  await dressedFrom(page, WIDE);
  await open(page, 'locale=en&view=week&date=2027-01-12');
  const made = await create(page, {
    workspace: 'Lab equipment',
    type: 'Maintenance',
    resource: RESOURCE,
    start: '2027-01-12T09:00:00Z',
    end: '2027-01-12T12:00:00Z',
    description: 'Held',
  });
  await page.reload();
  const target = await bar(page, made, RESOURCE);
  await expect(target).toBeVisible();
  const [, , narrow] = await (async () => {
    await resized(page, 2150);
    return days(page);
  })();
  expect(narrow).toBeLessThan(288);
  try {
    // Moved by a day, then made a day longer; Escape lets go of a bar too.
    for (const gesture of ['move', 'resize', 'escape'] as const) {
      await resized(page, 2600);
      expect((await days(page))[2], gesture).toBe(288);
      const from = await stillCenter(page, target);
      const { x, width } = await box(target);
      const at = gesture === 'resize' ? x + width - 4 : from.x;
      await page.mouse.move(at, from.y);
      await page.mouse.down();
      await page.mouse.move(at + 144, from.y, { steps: 8 });
      await page.mouse.move(at + 288, from.y, { steps: 8 });
      await resized(page, 2150);
      expect((await days(page))[2], gesture).toBe(288);
      if (gesture === 'escape') {
        await page.keyboard.press('Escape');
        await page.mouse.up();
      } else {
        const written = nextWrite(page, 'PATCH');
        await page.mouse.up();
        const { start, end } = (await (await written).json()) as Booking;
        expect([start, end].map((moment) => new Date(moment).toISOString().slice(0, 13))).toEqual(
          gesture === 'move' ? ['2027-01-13T09', '2027-01-13T12'] : ['2027-01-13T09', '2027-01-14T12'],
        );
      }
      await settles(page);
      expect(await days(page), gesture).toEqual(['2027-01-10', '2027-01-17', narrow]);
      await expect(target).toBeInViewport();
    }
  } finally {
    expect((await page.request.delete(`/scheduler/v1/bookings/${made.id}`)).status()).toBe(204);
  }
});

test('a week’s first and last day are told whole, whichever width its days share', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-18T10:00:00Z'));
  await page.setViewportSize({ width: 2150, height: 800 });
  await dressedFrom(page, WIDE);
  await open(page, 'locale=en&view=week&date=2026-12-24');
  await page.evaluate(() => {
    const told: string[][] = [];
    Object.assign(window, { told });
    document.addEventListener('os-view-change', (event) => {
      const { visibleStart, visibleEnd } = (event as CustomEvent<{ visibleStart: Date; visibleEnd: Date }>).detail;
      told.push([visibleStart, visibleEnd].map((at) => at.toISOString()));
    });
  });
  const last = () => page.evaluate(() => (window as unknown as { told: string[][] }).told.at(-1));
  // Midnights in Berlin, the zone the page shows.
  for (const width of [2130, 2101, 2077, 2050, 2023, 1999, 1960, 1937]) {
    await resized(page, width);
    await control(page, 'forward').click();
    await opensOn(page, '2026-12-27 00:00');
    await expect.poll(last, String(width)).toEqual(['2026-12-26T23:00:00.000Z', '2027-01-02T23:00:00.000Z']);
    await control(page, 'back').click();
    await opensOn(page, '2026-12-20 00:00');
    await expect.poll(last, String(width)).toEqual(['2026-12-19T23:00:00.000Z', '2026-12-26T23:00:00.000Z']);
  }
});

test('in a text twice as large a week’s days share the axis only where each still holds its name', async ({ page }) => {
  test.setTimeout(60_000); // eighteen new widths, each until the days stand still
  await page.clock.setFixedTime(new Date('2026-12-18T10:00:00Z'));
  await page.setViewportSize({ width: 930, height: 800 });
  await open(page, 'locale=en&view=week&date=2026-12-24');
  await opensOn(page, '2026-12-20 00:00');
  expect((await days(page))[2]).toBeLessThan(100);
  const text = (size: string) =>
    page.locator('os-timeline').evaluate((element, to) => {
      (element as HTMLElement).style.fontSize = to;
    }, size);
  /** Whether two days’ names nearly touch. */
  const cramped = () =>
    page.locator('os-timeline .b-sch-header-row:last-of-type .b-sch-header-time-axis-cell').evaluateAll((cells) =>
      cells.some((cell) => {
        const words = document.createRange();
        words.selectNodeContents(cell);
        return words.getBoundingClientRect().width > cell.getBoundingClientRect().width - 6;
      }),
    );
  // Letters are wider on some systems than on others: Verdana's are as wide as any there.
  const letters = (font: string) =>
    page.locator('os-timeline').evaluate((element, to) => {
      (element as HTMLElement).style.fontFamily = to;
    }, font);
  for (const font of ['', 'Verdana, "DejaVu Sans"']) {
    await letters(font);
    for (const size of ['24px', '32px', '40px']) {
      await text(size); // while it’s open
      // The name column takes more of the element in this text, and the days what is left of it.
      for (const width of [930, 1050, 1150]) {
        await resized(page, width);
        expect(await cramped(), `${size} at ${width}, ${font}`).toBe(false);
      }
    }
  }
  await letters('');
  await text('');
  await resized(page, 930);
  expect((await days(page)).slice(0, 2)).toEqual(['2026-12-20', '2026-12-27']);
});

test('Ctrl and the wheel, a pinch and a double press on a day’s name don’t zoom the timeline its own way', async ({
  page,
}) => {
  await open(page, 'locale=en&view=week&date=2026-12-24');
  await settles(page);
  const before = await days(page);
  const head = page.locator('os-timeline .b-sch-header-row:last-of-type .b-sch-header-time-axis-cell').nth(2);
  for (const place of [head, axis(page)]) {
    // As a trackpad's pinch comes. What the timeline leaves alone, the browser takes for its own zoom.
    const left = await place.evaluate((node) =>
      node.dispatchEvent(
        new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true, composed: true }),
      ),
    );
    expect(left).toBe(true);
    await settles(page);
    expect(await days(page)).toEqual(before);
  }
  await head.dblclick();
  await settles(page);
  expect(await days(page)).toEqual(before);
});

test('a name column made wider or narrower leaves the days it moves beside their week', async ({ page }) => {
  await page.setViewportSize({ width: 2150, height: 800 });
  await dressedFrom(page, WIDE);
  await open(page, 'locale=en&view=week&date=2026-12-24');
  await opensOn(page, '2026-12-20 00:00');
  const [from, to, wide] = await days(page);
  const splitter = page.locator('os-timeline .b-grid-splitter').first();
  const { x, y, width } = await box(splitter);
  await page.mouse.move(x + width / 2, y + 100);
  await page.mouse.down();
  await page.mouse.move(x + 100, y + 100, { steps: 8 });
  await page.mouse.up();
  await settles(page);
  expect((await days(page)).slice(0, 2)).toEqual([from, to]);
  expect((await days(page))[2]).toBeLessThan(wide);
});
