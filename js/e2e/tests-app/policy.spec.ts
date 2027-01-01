/**
 * The look under the content security policy (M11 spec §3), in Chromium and Firefox: MUI's styles are inserted by
 * script, which the policy allows only through the CSSOM. Where a browser refuses them, the pages stand unstyled, so
 * this looks at what is drawn: the theme's colours on My leave, the Team calendar and an open dialog; light or dark as
 * chosen from the first paint, before the app's script has run; paper that stays white; and the ring of the focus.
 * Every page of `fixtures.ts` also fails its test on a refusal of the policy.
 */
import type { Page } from '@playwright/test';
import { PEOPLE } from './api';
import { expect, problems, test } from './fixtures';
import { leaveOrganization } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');

/** The theme's colours (js/app-web/src/theme/theme.ts), as a browser says them. */
const ACCENT = { light: 'rgb(47, 91, 234)', dark: 'rgb(143, 168, 255)' };
const GROUND = { light: 'rgb(255, 255, 255)', dark: 'rgb(18, 19, 23)' };
/** Where the browser keeps the choice (js/app-web/src/theme/mode.ts). */
const MODE_KEY = 'os-mode';

let made: Promise<string> | undefined;
/** An organization with Leave, in which Alice is a person: one for the file. */
function withLeave(tag: string): Promise<string> {
  made ??= leaveOrganization(`Policy ${tag}`);
  return made;
}

/** What the browser says about the page's styles and scripts, its refusals above all. */
function refusals(page: Page): string[] {
  const said: string[] = [];
  page.on('console', (message) => {
    if (/content.security.policy|refused to|blocked/i.test(message.text())) said.push(message.text());
  });
  return said;
}

const styleOf = (page: Page, selector: string, property: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);

const chosen = (page: Page, mode: string) =>
  page.addInitScript(([key, value]) => window.localStorage.setItem(key as string, value as string), [MODE_KEY, mode]);

/** The page of Leave at `path`, signed in, its heading there. */
async function openLeave(page: Page, tag: string, path = ''): Promise<void> {
  const organization = await withLeave(tag);
  if (!page.url().includes('/o/')) await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/leave${path}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

const tagOf = (info: { project: { name: string }; retry: number; repeatEachIndex: number }) =>
  `${info.project.name}${info.retry}-${info.repeatEachIndex}`;

/** My leave's cards: what is left of each allowance, the next time off and a long weekend. */
const balances = (page: Page) => page.getByRole('list', { name: t('app.leave.words.ui.balances.title'), exact: true });

test('the theme’s styles apply on My leave, the Team calendar and in a dialog; the policy refuses nothing', async ({
  page,
}, info) => {
  const said = refusals(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await openLeave(page, tagOf(info));
  // The page's own; with nothing planned, the list under it has the same one.
  const record = page.getByRole('button', { name: t('app.leave.home.record'), exact: true }).first();
  await expect(record).toHaveCSS('background-color', ACCENT.light);
  // MUI's own rules, inserted by script: a refused style leaves this empty.
  expect((await styleOf(page, 'html', '--mui-palette-primary-main')).toUpperCase()).toBe('#2F5BEA');
  await expect(balances(page)).toBeVisible();

  await openLeave(page, tagOf(info), '/calendar');
  await expect(page.locator('os-timeline .b-scheduler')).toBeVisible();
  await expect(record).toHaveCSS('background-color', ACCENT.light);
  await record.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel(t('app.leave.request.first'))).toBeVisible();
  // Alice's own leave, which waits for approval: it is asked for, though HR may record other people's.
  await expect(dialog.getByRole('button', { name: t('app.leave.request.submit'), exact: true })).toHaveCSS(
    'background-color',
    ACCENT.light,
  );
  expect(problems(page)).toEqual([]);
  expect(said).toEqual([]);
});

test('light or dark, as chosen, is there before the app’s script has run', async ({ page }) => {
  const said = refusals(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await chosen(page, 'dark');
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/assets\/.*\.js$/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/sign-in', { waitUntil: 'commit' });
  await expect(page.locator('html')).toHaveAttribute('data-scheme', 'dark');
  await expect(page.locator('html')).toHaveCSS('background-color', GROUND.dark);
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(0); // the app hasn't started
  release();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.signIn.title'));
  await expect(page.locator('html')).toHaveAttribute('data-scheme', 'dark');
  await expect(page.locator('html')).toHaveCSS('background-color', GROUND.dark);
  expect(said).toEqual([]);
});

test('dark chosen on a light system is dark for the browser’s own controls and the elements too', async ({
  page,
}, info) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await chosen(page, 'dark');
  await openLeave(page, tagOf(info), '/calendar');
  await expect(page.locator('os-timeline .b-scheduler')).toBeVisible();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await expect(page.locator('os-timeline')).toHaveCSS('color-scheme', 'dark');
  await expect(page.getByRole('button', { name: t('app.leave.home.record'), exact: true })).toHaveCSS(
    'background-color',
    ACCENT.dark,
  );
});

for (const [name, mode, system, path, drawn] of [
  ['dark chosen: My leave', 'dark', 'light', '', 'main'],
  ['a dark system: My leave', 'system', 'dark', '', 'main'],
  ['a dark system: the Team calendar', 'system', 'dark', '/calendar', 'os-timeline'],
] as const) {
  test(`paper is white with ${name}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: system });
    await chosen(page, mode);
    await openLeave(page, tagOf(info), path);
    await expect(page.locator('html')).toHaveCSS('background-color', GROUND.dark);
    await expect(path === '' ? balances(page) : page.locator('os-timeline .b-grid-row').first()).toBeVisible();
    await page.emulateMedia({ media: 'print', colorScheme: system });
    await expect(page.locator('html')).toHaveCSS('background-color', GROUND.light);
    for (const part of ['html', drawn]) {
      await expect(page.locator(part)).toHaveCSS('color-scheme', 'light');
    }
    // Every text of the page and of the elements in it: dark on a light ground, or a button's own pair.
    const printed = () =>
      page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const light = (color: string): { value: number; seen: boolean } => {
          if (!context) throw new Error('no canvas');
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
          return { value: (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255, seen: a > 127 };
        };
        const above = (node: Node): Element | null => {
          const parent = node.parentNode;
          return parent instanceof ShadowRoot ? parent.host : parent instanceof Element ? parent : null;
        };
        const found: string[] = [];
        let texts = 0;
        const read = (root: Node) => {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (node instanceof Element) {
              if (node.shadowRoot) read(node.shadowRoot);
              continue;
            }
            const text = node.textContent?.trim();
            const holder = above(node);
            if (!text || !holder?.checkVisibility({ visibilityProperty: true })) continue;
            if (holder.closest('style, script, button')) continue;
            texts += 1;
            let ground = 1; // the paper
            for (let at: Element | null = holder; at; at = above(at)) {
              const { value, seen } = light(getComputedStyle(at).backgroundColor);
              if (seen) {
                ground = value;
                break;
              }
            }
            const ink = light(getComputedStyle(holder).color).value;
            if (ground < 0.8 || ink > 0.55)
              found.push(`${text.slice(0, 40)}: ${ink.toFixed(2)} on ${ground.toFixed(2)}`);
          }
        };
        read(document.body);
        return { texts, pale: found };
      });
    // The timeline's header fades to its new colours in 0.15 s, which a printer doesn't show.
    await expect.poll(async () => (await printed()).pale).toEqual([]);
    expect((await printed()).texts).toBeGreaterThan(15);
  });
}

test('“Getting started” begins and ends where the page under it does, however wide the window is', async ({
  page,
}, info) => {
  await openLeave(page, tagOf(info));
  const started = page.getByRole('region', { name: t('app.checklist.title'), exact: true });
  await expect(started).toBeVisible();
  await expect(balances(page)).toBeVisible();
  for (const width of [2500, 1400, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    // How far the two are apart, at the left and at the right. Asked until it is right: a new width takes the page a
    // few frames, as the sidebar comes or goes and the cards find their columns.
    const apart = async () => {
      const [box, cards] = [await started.boundingBox(), await balances(page).boundingBox()];
      if (!box || !cards) return null;
      return [box.x - cards.x, box.x + box.width - cards.x - cards.width].map((by) => Math.floor(Math.abs(by)));
    };
    await expect.poll(apart, { message: `left and right at ${width}` }).toEqual([0, 0]);
  }
});

test('the focus has the theme’s ring on a field, a link and a button', async ({ page, browserName }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/sign-in');
  const field = page.getByLabel(t('app.signIn.email'));
  const reached = [
    field,
    page.getByRole('link', { name: t('app.signIn.forgot'), exact: true }),
    page.getByRole('button', { name: t('app.signIn.submit'), exact: true }),
  ];
  await expect(field).toBeVisible();
  for (const target of reached) {
    for (let step = 0; step < 12; step += 1) {
      if (await target.evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(target, browserName).toBeFocused();
    if (target === field) {
      // The ring is around the box the field stands in: its edge in the accent, and a paler one outside it.
      const box = field.locator('..');
      await expect(box).toHaveCSS('box-shadow', /0px 0px 0px 3px/);
      await expect(box.locator('fieldset')).toHaveCSS('border-top-color', ACCENT.light);
      continue;
    }
    await expect(target).toHaveCSS('outline-color', ACCENT.light);
    await expect(target).toHaveCSS('outline-style', 'solid');
    await expect(target).toHaveCSS('outline-width', '2px');
  }
});
