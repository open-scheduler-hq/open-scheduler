/**
 * A read that is slow, while the reader is back at the days the view has: its answer doesn't take their place, and its
 * failure isn't told of them. A read of everything that was asked for on the way is made up for.
 */
import { expect, type Page, type Request, test } from '@playwright/test';
import { closeWindows, openPage } from './helpers';

const HOME = { date: '2026-12-14', from: '2026-12-14', to: '2026-12-20' };
const AWAY = { date: '2027-09-20', from: '2027-09-20', to: '2027-09-26' };

const VIEWS = [
  { tag: 'os-timeline', path: '/', query: `view=week&date=${HOME.date}`, names: ['date'], entry: '.b-sch-event' },
  {
    tag: 'os-calendar',
    path: '/demo/calendar',
    query: `view=week&date=${HOME.date}`,
    names: ['date'],
    entry: '.b-cal-event-wrap',
  },
  {
    tag: 'os-list',
    path: '/demo/list',
    query: `from=${HOME.from}&to=${HOME.to}`,
    names: ['from', 'to'],
    entry: '.b-grid-row',
  },
] as const;

test.afterEach(closeWindows);

/** Opens a view at `HOME`, and then lets each read wait until it's let go. */
async function opened(page: Page, { tag, path, query, names, entry }: (typeof VIEWS)[number]) {
  await page.addInitScript(() => {
    const told: string[] = [];
    Object.assign(window, { told });
    for (const type of ['os-loaded', 'os-error']) document.addEventListener(type, () => told.push(type));
  });
  await openPage(page, path, `locale=en&${query}`, 'Alice', tag);
  // Bryntum keeps the bars it let go of in the page, out of sight, with their texts.
  const entries = page.locator(`${tag} ${entry}`).filter({ visible: true });
  await expect(entries.first()).toBeVisible();
  await page.waitForTimeout(600); // the view has settled
  /** What the view told of its reads since the last look. */
  const news = () => page.evaluate(() => (window as unknown as { told: string[] }).told.splice(0));
  const shown = (await entries.allTextContents()).sort();
  await news();

  const asked: string[] = [];
  const waiting: ((how: 'answer' | 'fail') => Promise<void>)[] = [];
  await page.route(
    (url) => url.pathname.endsWith('/timeline'),
    (route) => {
      asked.push(new URL(route.request().url()).searchParams.get('from')?.slice(0, 7) ?? '');
      waiting.push((how) => (how === 'answer' ? route.continue() : route.abort()));
    },
  );
  /** Lets the reads on their way go, and waits until the view had time to take them in. */
  const letGo = async (how: 'answer' | 'fail') => {
    const over = (request: Request) => request.url().includes('/timeline?');
    for (const go of waiting.splice(0)) {
      const done =
        how === 'answer' ? page.waitForEvent('requestfinished', over) : page.waitForEvent('requestfailed', over);
      await go(how);
      await done;
    }
    await page.waitForTimeout(600);
  };
  const to = async (days: typeof HOME) => {
    await page.locator(tag).evaluate(
      (element, set) => {
        for (const [name, value] of set) element.setAttribute(name, value);
      },
      names.map((name) => [name, days[name]] as const),
    );
    // Each asks at once, if it does; the timeline once more when it knows how many days it shows.
    await page.waitForTimeout(500);
  };
  const reload = () =>
    page.locator(tag).evaluate((element) => void (element as HTMLElement & { reload(): Promise<void> }).reload());
  return { asked, letGo, to, reload, news, entries, shown };
}

for (const view of VIEWS) {
  for (const how of ['answer', 'fail'] as const) {
    test(`<${view.tag}>: what was read for days the reader left again changes nothing when it comes late (${how})`, async ({
      page,
    }) => {
      const { asked, letGo, to, news, entries, shown } = await opened(page, view);
      await to(AWAY);
      await expect.poll(() => asked.at(-1)).toBe('2027-09');
      await to(HOME);
      await letGo(how);
      expect(await news()).toEqual([]);
      expect((await entries.allTextContents()).sort()).toEqual(shown);
      expect(asked).not.toContain('2026-12'); // it was there all along
    });
  }

  test(`<${view.tag}>: a read of everything asked for on the way is made up for back at the days before`, async ({
    page,
  }) => {
    const { asked, letGo, to, reload, news, entries, shown } = await opened(page, view);
    await to(AWAY);
    await expect.poll(() => asked.at(-1)).toBe('2027-09');
    await reload();
    await to(HOME);
    await expect.poll(() => asked.at(-1)).toBe('2026-12');
    await letGo('answer');
    expect(await news()).toEqual(['os-loaded']);
    expect((await entries.allTextContents()).sort()).toEqual(shown);
  });
}
