/**
 * The phone's bar (M10 spec §2.4, M11 spec §3), on a German phone in Chromium and WebKit: at the window's bottom edge
 * from its first paint, while nothing is known yet, on a page still loading, on a short one and on a long one, whose
 * last line it never covers; above a phone's own bar; its names whole at 320 px, and in a text twice as large without a
 * break in a word; and "More", a sheet that closes on a choice.
 */
import type { Locator, Page } from '@playwright/test';
import { PEOPLE, signedIn } from './api';
import { expect, test } from './fixtures';
import { cutNames, leaveOrganization } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('de');
test.use({ locale: 'de-DE', viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });

/** What stands at the window's bottom edge and sticks there: where it begins and ends, and the window's height. */
const atTheEdge = (page: Page) =>
  page.evaluate(() => {
    for (let at = document.elementFromPoint(innerWidth / 2, innerHeight - 2); at; at = at.parentElement) {
      if (getComputedStyle(at).position !== 'sticky') continue;
      const { top, bottom } = at.getBoundingClientRect();
      return { top, bottom, window: innerHeight };
    }
    return null;
  });

/** The bar ends where the window does. */
async function expectAtTheEdge(page: Page, when: string): Promise<{ top: number; bottom: number }> {
  const found = await atTheEdge(page);
  if (!found) throw new Error(`no bar at the window's bottom edge ${when}`);
  expect(Math.abs(found.bottom - found.window), `${when}: ${JSON.stringify(found)}`).toBeLessThan(1);
  return found;
}

/** Holds the answers of the paths that match until the function it gives is called. */
async function hold(page: Page, paths: RegExp): Promise<() => Promise<void>> {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(paths, async (route) => {
    await held;
    await route.continue().catch(() => undefined); // a page left meanwhile asks no more
  });
  return async () => {
    release();
    await page.unroute(paths);
  };
}

test('the sheet stands in its place at once for a person who asked for less motion', async ({ page }, info) => {
  const organization = await leaveOrganization(`Ruhe ${info.project.name}${info.retry}-${info.repeatEachIndex}`, 'de');
  await signIn(page, PEOPLE.alice, t);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/o/${organization}/people`);
  await page.getByRole('button', { name: t('app.nav.more'), exact: true }).tap();
  const sheet = page.getByRole('dialog', { name: t('app.nav.more') });
  await expect(sheet).toBeAttached();
  // The slide's own length: on a slow computer a slide would be over by the time somebody looks for one.
  const slide = await sheet.evaluate((paper) => [paper.style.transitionProperty, paper.style.transitionDuration]);
  expect(slide).toEqual(['transform', '0ms']);
});

test('the bar is at the window’s edge from its first paint, and never over the page’s last line', async ({
  page,
}, info) => {
  test.slow();
  const tag = `${info.project.name}${info.retry}-${info.repeatEachIndex}`;
  const organization = await leaveOrganization(`Leiste ${tag}`, 'de');
  await signIn(page, PEOPLE.alice, t);
  const nav = page.getByRole('navigation', { name: t('app.nav.label') });
  const more = page.getByRole('button', { name: t('app.nav.more'), exact: true });

  // Before the shell has read anything: the bar's place is there, and no name that could move yet.
  const all = await hold(page, /\/api\/(v1\/(workspaces|me|plugins)|app\/v1\/products)/);
  await page.goto(`/o/${organization}/people`);
  await expect(page.getByRole('banner').getByRole('button', { name: 'Alice', exact: true })).toBeVisible();
  await expect.poll(() => atTheEdge(page)).not.toBeNull();
  const first = await expectAtTheEdge(page, 'before anything is read');
  await expect(more).toHaveCount(0);
  await all();
  await expect(more).toBeVisible();
  const known = await expectAtTheEdge(page, 'once it is read');
  expect(Math.abs(known.top - first.top)).toBeLessThan(1);

  // A page whose own list is still loading: "More" is where it stays, and a tap opens it.
  const list = await hold(page, /\/api\/v1\/plugins\/products\/people/);
  await page.reload();
  await expect(more).toBeVisible();
  await expectAtTheEdge(page, 'while the page loads');
  const before = await more.boundingBox();
  await more.tap();
  const sheet = page.getByRole('dialog', { name: t('app.nav.more') });
  await expect(sheet.getByRole('link', { name: t('app.nav.people'), exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(more).toBeFocused();
  await list();
  await expect(page.getByRole('link', { name: 'Alice', exact: true })).toBeVisible();
  expect(await more.boundingBox()).toEqual(before);

  // A choice in the sheet closes it, and the new page's heading has the focus.
  await more.tap();
  await sheet.getByRole('link', { name: t('app.nav.locations'), exact: true }).tap();
  await expect(page).toHaveURL(new RegExp(`/o/${organization}/locations$`));
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();

  // A page longer than the window: at the edge all the way, the page's end above it once scrolled there.
  await page.goto(`/o/${organization}/admin/products`);
  await expect(page.getByRole('main').getByRole('heading', { level: 2 }).first()).toBeVisible();
  await expect(more).toBeVisible();
  // The heading may be the navigation's, there before the page's own list is.
  const beyond = () => page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  await expect.poll(beyond, 'the page is longer than the window').toBeGreaterThan(100);
  await expectAtTheEdge(page, 'at the top of a long page');
  await page.evaluate(() => window.scrollTo(0, 80));
  await expectAtTheEdge(page, 'in the middle of a long page');
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const end = await expectAtTheEdge(page, 'at the end of a long page');
  const last = await page.getByRole('main').evaluate((main) => main.getBoundingClientRect().bottom);
  expect(last).toBeLessThanOrEqual(end.top + 0.5);

  // Opening and closing what stands in the bars moves nothing: the page stays where it was read.
  await page.evaluate(() => window.scrollTo(0, 120));
  for (const opener of [more, page.getByRole('button', { name: 'Alice', exact: true })]) {
    await opener.evaluate((button: HTMLElement) => button.click()); // Playwright's own tap may scroll by itself
    const opened = page.getByRole('dialog').or(page.getByRole('menu'));
    await expect(opened).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-floating]')).toHaveCount(0); // its ground, too, which covers the window
    await expect(opener).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(120);
  }
  // What takes the focus on the page isn't under a bar: the first control from the page's end, the last from its start.
  const controls = page.getByRole('main').locator('a:visible, button:visible');
  for (const [control, from] of [
    [controls.first(), 'end'],
    [controls.last(), 'start'],
  ] as const) {
    await page.evaluate((to) => window.scrollTo(0, to === 'end' ? document.documentElement.scrollHeight : 0), from);
    await control.focus();
    const box = await control.boundingBox();
    expect(box?.y ?? 0, `from the ${from}`).toBeGreaterThanOrEqual(57);
    expect((box?.y ?? 0) + (box?.height ?? 0), `from the ${from}`).toBeLessThanOrEqual(
      (await atTheEdge(page))?.top ?? 0,
    );
  }

  // The names, whole in German on the narrowest phone.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`/o/${organization}/leave`);
  await expect(nav.getByRole('link', { name: 'Mein Urlaub', exact: true })).toBeVisible();
  expect(await cutNames(nav)).toEqual([]);
  const [name] = await nav.getByRole('link').locator('span').all();
  if (!name) throw new Error('the bar has no names');
  await expect(name).toHaveCSS('text-align', 'center'); // also the second line of a name
  await expectAtTheEdge(page, 'at 320 px');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('a field that takes the focus stands between the header and the bar, a refused one too', async ({
  page,
}, info) => {
  const organization = await leaveOrganization(`Feld ${info.project.name}${info.retry}-${info.repeatEachIndex}`, 'de');
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/admin/organization`);
  await expect(page.getByRole('button', { name: t('app.nav.more'), exact: true })).toBeVisible();
  const fields = page.getByRole('main').getByRole('textbox');
  const expectClear = async (field: Locator, when: string) => {
    await expect(field, when).toBeFocused();
    await expect
      .poll(async () => {
        const box = await field.boundingBox();
        const bar = (await atTheEdge(page))?.top ?? 0;
        return box !== null && box.y >= 57 && box.y + box.height <= bar ? 'clear' : JSON.stringify({ box, bar });
      }, when)
      .toBe('clear');
  };
  /** Scrolled to the page's end, once nothing moves the page for the field that took the focus last. */
  const toTheEnd = async () => {
    for (let i = 0; i < 3; i += 1) await page.evaluate(() => new Promise((next) => requestAnimationFrame(next)));
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    expect((await fields.first().boundingBox())?.y).toBeLessThan(0);
  };
  const save = () =>
    page
      .getByRole('main')
      .locator('button[type=submit]')
      .first()
      .evaluate((button: HTMLElement) => button.click());

  // The name emptied and saved from the page's end, with the focus still in it (a phone's button takes none).
  await fields.first().fill('');
  await toTheEnd();
  await save();
  await expectClear(fields.first(), 'refused, with the focus in it');

  // And with the focus nowhere: it goes to the name.
  await fields.first().blur();
  await toTheEnd();
  await save();
  await expectClear(fields.first(), 'refused');

  // By keys from the control after it, which stands at the window's top.
  await fields.first().fill('Feld');
  await page.keyboard.press('Tab');
  await page.evaluate(() => {
    const after = document.activeElement?.getBoundingClientRect();
    window.scrollBy(0, (after?.top ?? 0) - 70);
  });
  await page.keyboard.press('Shift+Tab');
  await expectClear(fields.first(), 'by keys');
});

test('the bar’s entries stand above the phone’s own bar, and sideways nothing is under its camera', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName !== 'chromium', 'only Chromium lets a test say where the phone’s own bar is');
  const organization = await leaveOrganization(`Rand ${info.retry}-${info.repeatEachIndex}`, 'de');
  await signIn(page, PEOPLE.alice, t);
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 34, bottomMax: 34 } });
  await page.goto(`/o/${organization}/leave`);
  const more = page.getByRole('button', { name: t('app.nav.more'), exact: true });
  await expect(more).toBeVisible();
  await expectAtTheEdge(page, 'with a phone’s own bar');
  const box = await more.boundingBox();
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(700 - 34 + 0.5);

  // Held sideways, neither the frame's parts nor the page lie under the camera.
  await devtools.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: 59, right: 59 } });
  await page.setViewportSize({ width: 844, height: 390 });
  const mark = page.getByRole('banner').getByRole('link').first();
  const person = page.getByRole('button', { name: 'Alice', exact: true });
  const sidebar = page.getByRole('navigation', { name: t('app.nav.label') });
  await expect(sidebar).toBeVisible();
  // The bar at the window's edge has the sidebar's name, and goes as the sidebar comes.
  await expect(async () => {
    for (const part of [mark, sidebar, person, page.getByRole('main')]) {
      const at = await part.boundingBox();
      expect(at?.x ?? 0).toBeGreaterThanOrEqual(59);
      expect((at?.x ?? 0) + (at?.width ?? 0)).toBeLessThanOrEqual(844 - 59);
    }
  }).toPass({ timeout: 5000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(844);
});

for (const language of ['de', 'en'] as const) {
  test.describe(`a text twice as large, ${language}`, () => {
    test.use({ locale: language === 'de' ? 'de-DE' : 'en-US' });

    test('breaks no word in the bar, which shows fewer pages and has the rest under “More”', async ({
      page,
      browserName,
    }, info) => {
      test.skip(browserName !== 'chromium', 'only Chromium lets a test set the text’s size');
      const words = textsOf(language);
      const tag = `${language}${info.project.name}${info.retry}-${info.repeatEachIndex}`;
      const organization = await leaveOrganization(`Schrift ${tag}`, language);
      const alice = await signedIn(PEOPLE.alice);
      for (const product of ['equipment', 'planning']) {
        await alice.app('POST', `/products/products.${product}`, { answers: {} }, organization);
      }
      await signIn(page, PEOPLE.alice, words);
      const nav = page.getByRole('navigation', { name: words('app.nav.label') }).first();
      // The bar's own: the timeline's toolbar may have a "More" too.
      const more = nav.getByRole('button', { name: words('app.nav.more'), exact: true });
      const devtools = await page.context().newCDPSession(page);
      /** The names, each word of one that takes more than one line, the letters' size and the bar's height. */
      const look = () =>
        nav.evaluate((bar) => {
          const labels = [...bar.querySelectorAll<HTMLElement>('.MuiBottomNavigationAction-label')];
          const broken: string[] = [];
          for (const label of labels) {
            const text = label.firstChild as Text;
            for (const word of text.data.matchAll(/\S+/g)) {
              const range = document.createRange();
              range.setStart(text, word.index);
              range.setEnd(text, word.index + word[0].length);
              if (new Set([...range.getClientRects()].map((line) => Math.round(line.top))).size > 1)
                broken.push(word[0]);
            }
          }
          return {
            names: labels.map((label) => label.textContent),
            broken,
            size: Number.parseFloat(getComputedStyle(labels[0] as HTMLElement).fontSize),
            height: bar.getBoundingClientRect().height,
          };
        });
      for (const path of ['leave', 'equipment/all', 'planning']) {
        await devtools.send('Page.setFontSizes', { fontSizes: { standard: 16, fixed: 16 } });
        await page.setViewportSize({ width: 390, height: 700 });
        await page.goto(`/o/${organization}/${path}`);
        await expect(more).toBeVisible();
        const usual = await look();
        expect(usual.names, path).toHaveLength(4);
        expect(usual.size).toBe(11);
        await devtools.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 32 } });
        await page.reload();
        await expect(more).toBeVisible();
        for (const width of [390, 360, 320]) {
          await page.setViewportSize({ width, height: 700 });
          const about = `${path} at ${width}`;
          await expect.poll(async () => (await look()).names, about).toHaveLength(3);
          const larger = await look();
          expect(larger.broken, about).toEqual([]);
          expect(await cutNames(nav), about).toEqual([]);
          expect(larger.size, about).toBeGreaterThan(usual.size);
          expect(larger.height, about).toBeLessThanOrEqual(76); // two lines of names, as at the usual size
          expect(larger.names, about).toEqual([...usual.names.slice(0, 2), usual.names[3]]);
        }
        await more.tap();
        const sheet = page.getByRole('dialog', { name: words('app.nav.more') });
        await expect(sheet.getByRole('link', { name: usual.names[2] ?? '', exact: true })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
      }
    });
  });
}
