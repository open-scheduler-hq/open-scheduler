/**
 * A page that shows a timeline or a calendar gives it the window: the title, what narrows the plan and the buttons
 * share one line over it, and it reaches to the window's end whatever stands above it, so its rows scroll and not the
 * page. On a phone the line takes more than one, and the plan still ends over the bar. Who is off, beside the Team
 * calendar's title, takes one line however many they are.
 */
import type { Page } from '@playwright/test';
import { addDays, asPerson, every, PEOPLE } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, productWorkspace, startOfDay, tagOf, todayIn } from './products';
import { signIn } from './session';
import { PACK_IDS } from './templates';
import { textsOf } from './texts';

const ZONE = 'Europe/Berlin';
const PLANS = 'os-timeline, os-calendar, os-list';

/** Leave, Equipment with a room, and Planning, with one person who isn't the reader: so the notice about it shows. */
async function company(page: Page, name: string, language: 'en' | 'de') {
  const alice = await asPerson(page);
  const organization = await germanOrganization(alice, name, language, ZONE);
  for (const product of ['leave', 'equipment', 'planning']) {
    await alice.app('POST', `/products/products.${product}`, { answers: {} }, organization);
  }
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  await library('POST', '/plugins/products/people', { name: 'Nora Vogt', fields: {} });
  const equipment = await library<{ categories: { resource_type_id: string; preset: string }[] }>(
    'GET',
    '/plugins/products/equipment',
  );
  const rooms = equipment.categories.find((category) => category.preset === 'room');
  await library('POST', '/plugins/products/equipment/items', { category_id: rooms?.resource_type_id, name: 'Ada' });
  const own = { name: 'Studio', description: 'Who works on what, and when', time_zone: ZONE };
  return { organization, workspace: (await library<{ id: string }>('POST', '/workspaces', own)).id };
}

/** Where the plan stands in the window, once it stands still, and how much the page scrolls either way. */
async function measured(page: Page) {
  const plan = page.locator(PLANS).filter({ visible: true });
  await expect(plan).toHaveCount(1);
  let last = '';
  let found = { top: 0, bottom: 0, window: 0, down: 0, across: 0, floor: 0 };
  await expect(async () => {
    found = await plan.evaluate((element) => {
      const { top, bottom } = element.getBoundingClientRect();
      const { scrollHeight, scrollWidth, clientWidth } = document.documentElement;
      const bar = [...document.querySelectorAll('nav')].map((nav) => nav.getBoundingClientRect());
      const phone = bar.find((box) => box.width >= clientWidth && box.bottom >= innerHeight - 1);
      return {
        top: Math.round(top),
        bottom: Math.round(bottom),
        window: innerHeight,
        down: scrollHeight - innerHeight,
        across: scrollWidth - clientWidth,
        floor: Math.round(phone ? phone.top : innerHeight),
      };
    });
    const now = JSON.stringify(found);
    const same = now === last;
    last = now;
    expect(same, now).toBe(true);
  }).toPass({ intervals: [300], timeout: 15_000 });
  return found;
}

test('the timelines and calendars have the window but for a line above them', async ({ page }, info) => {
  const german = info.project.name === 'german';
  const language = german ? 'de' : 'en';
  const t = textsOf(language);
  await signIn(page, PEOPLE.alice, t);
  const { organization, workspace } = await company(page, `Plan room ${tagOf(language, info)}`, language);
  const phone = (page.viewportSize()?.width ?? 1400) < 600;
  // The header is 57 px high. Under it, on a desktop: one line, and what the page has to say besides.
  const pages: [path: string, desktop: number, phone?: number][] = [
    ['equipment/calendar?show=timeline', 185, 340],
    ['equipment/calendar?show=calendar', 185, 340],
    ['equipment/all', 185, 350],
    ['leave/calendar', 190], // with the notice that the reader isn't in People
    ['planning', 175], // with the checklist
    // With an AI that books, which another test may have set up, "Describe it" is there and the hint under it.
    [`w/${workspace}?view=timeline`, 150, 330],
    [`w/${workspace}?view=calendar`, 150, 330],
    [`w/${workspace}?view=list`, 150, 330],
  ];
  // Equipment's in a smaller window too: they have the most beside the title.
  const smaller = { width: 1280, height: 800 };
  const sizes = [page.viewportSize() ?? smaller, ...(phone ? [] : [smaller])];
  const menu = page.getByRole('button', { name: t('app.equipment.plan.menu'), exact: true });
  const seen = pages.flatMap((entry) =>
    (entry[0].startsWith('equipment/') ? sizes : sizes.slice(0, 1)).map((size) => ({ entry, size })),
  );
  for (const { entry, size } of seen) {
    const [path, desktop, narrow] = entry;
    await page.setViewportSize(size);
    await page.goto(`/o/${organization}/${path}`);
    // What stands beside the title comes with the plan, a moment after the page.
    if (path.startsWith('equipment/')) await expect(menu).toBeVisible();
    const plan = await measured(page);
    const said = `${path} at ${size.width}: ${JSON.stringify(plan)}`;
    expect.soft(plan.across, said).toBeLessThanOrEqual(0);
    const top = phone ? narrow : desktop;
    if (top !== undefined) expect.soft(plan.top, said).toBeLessThanOrEqual(top);
    // Down to the window's end, or a phone's bar, but for the page's edge.
    expect.soft(plan.floor - plan.bottom, said).toBeLessThanOrEqual(phone ? 40 : 24);
    // The open roles stand under the Schedule: it is the one page with more to scroll to.
    if (phone || path === 'planning') continue;
    expect.soft(plan.floor - plan.bottom, said).toBeGreaterThanOrEqual(0);
    expect.soft(plan.down, said).toBeLessThanOrEqual(0);
  }
});

test('on a phone, a calendar’s and a list’s own controls take two rows, and what they open stays in the window', async ({
  page,
}, info) => {
  const { width } = page.viewportSize() ?? { width: 1400 };
  test.skip(width >= 600, 'a phone’s');
  const t = textsOf('en');
  await signIn(page, PEOPLE.alice, t);
  const { organization, workspace } = await company(page, `Two rows ${tagOf('en', info)}`, 'en');
  for (const [view, panels] of [
    ['calendar', ['Resources', 'Filter']],
    ['list', ['Filter']],
  ] as const) {
    await page.goto(`/o/${organization}/w/${workspace}?view=${view}`);
    await measured(page);
    const bar = page.locator(`os-${view}`).getByRole('group', { name: t('ui.toolbar'), exact: true });
    const parts = bar.locator('button:visible, select:visible');
    const middles = await parts.evaluateAll((all) =>
      all.map((part) => {
        const { top, height } = part.getBoundingClientRect();
        return Math.round(top + height / 2);
      }),
    );
    expect.soft(new Set(middles).size, `${view}: ${middles}`).toBeLessThanOrEqual(2);
    for (const name of panels) {
      const button = bar.getByRole('button', { name, exact: true });
      await button.click();
      const panel = bar.getByRole('dialog');
      const [box, under] = [await panel.boundingBox(), await button.boundingBox()];
      if (!box || !under) throw new Error(`${view}: nothing opened`);
      expect.soft(box.x, `${view}, ${name}: from`).toBeGreaterThanOrEqual(0);
      expect.soft(box.x + box.width, `${view}, ${name}: to`).toBeLessThanOrEqual(width);
      expect.soft(box.y, `${view}, ${name}: under its button`).toBeGreaterThanOrEqual(under.y + under.height);
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
    }
  }
});

test('what a plan’s Filter and Resources open starts under its button, and follows when a phone is turned', async ({
  page,
}, info) => {
  const phone = (page.viewportSize()?.width ?? 1400) < 600;
  const language = info.project.name === 'german' ? 'de' : 'en';
  const t = textsOf(language);
  const resources = language === 'de' ? 'Ressourcen' : 'Resources';
  await signIn(page, PEOPLE.alice, t);
  const { organization, workspace } = await company(page, `Under ${tagOf(language, info)}`, language);
  for (const [view, names] of [
    ['timeline', ['Filter']],
    ['calendar', [resources, 'Filter']],
    ['list', ['Filter']],
  ] as const) {
    if (phone && view === 'timeline') continue; // a phone's opens in the menu
    await page.setViewportSize(phone ? { width: 740, height: 700 } : { width: 1280, height: 800 });
    await page.goto(`/o/${organization}/w/${workspace}?view=${view}`);
    await measured(page);
    const bar = page.locator(`os-${view}`).getByRole('group', { name: t('ui.toolbar'), exact: true });
    for (const name of names) {
      const button = bar.getByRole('button', { name, exact: true });
      await button.click();
      const panel = bar.getByRole('dialog');
      await expect(panel).toBeVisible(); // what isn't shown yet has no box
      const [box, under, row] = [await panel.boundingBox(), await button.boundingBox(), await bar.boundingBox()];
      if (!box || !under || !row) throw new Error(`${view}: nothing opened`);
      // Or as far before its button as it takes to end with the row.
      const start = Math.min(under.x, row.x + row.width - box.width);
      expect.soft(Math.abs(box.x - start), `${view}, ${name}`).toBeLessThanOrEqual(1);
      if (phone) {
        await page.setViewportSize({ width: 360, height: 740 });
        await measured(page);
        await expect(async () => {
          const turned = await panel.boundingBox();
          expect(turned?.x, `${view}, ${name}: from`).toBeGreaterThanOrEqual(0);
          expect((turned?.x ?? 0) + (turned?.width ?? 999), `${view}, ${name}: to`).toBeLessThanOrEqual(360);
        }).toPass({ timeout: 5_000 });
        await page.setViewportSize({ width: 740, height: 700 });
        await measured(page);
      }
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
    }
  }
});

test('a timeline’s own controls take one row, and a menu at its end has what there is no room for', async ({
  page,
}, info) => {
  const language = info.project.name === 'german' ? 'de' : 'en';
  const t = textsOf(language);
  const phone = (page.viewportSize()?.width ?? 1400) < 600;
  test.skip(phone, 'a phone has them all in the menu (phone.spec.ts)');
  await signIn(page, PEOPLE.alice, t);
  // The template's sample people are in teams, which can be folded.
  const alice = await asPerson(page);
  const organization = await germanOrganization(alice, `One row ${tagOf(language, info)}`, language, ZONE);
  const { workspace } = await alice.library<{ workspace: { id: string } }>(
    'POST',
    '/templates/apply',
    { template: PACK_IDS.vacation, locale: language, samples: true, parameters: { time_zone: ZONE } },
    organization,
  );
  for (const product of ['leave', 'planning']) {
    await alice.app('POST', `/products/products.${product}`, { answers: {} }, organization);
  }
  const bar = page.locator('os-timeline').getByRole('group', { name: t('ui.toolbar'), exact: true });
  const shown = (name: string) => bar.getByRole('button', { name, exact: true });
  const more = shown(t('ui.toolbar.more'));
  const folded = bar.locator('.os-toolbar-folded');
  const folding = [t('ui.group.expand_all'), t('ui.group.collapse_all')];
  const utilization = t('ui.utilization.button');
  const plugins = [t('ui.csv.export'), t('ui.ics.subscribe')];
  for (const path of ['planning', 'leave/calendar', `w/${workspace.id}?view=timeline`]) {
    await page.setViewportSize({ width: 2000, height: 800 });
    await page.goto(`/o/${organization}/${path}`);
    await measured(page);
    for (const text of plugins) await expect(shown(text)).toBeVisible();
    await expect(more).toHaveCount(0);
    for (const width of [1440, 1280, 1024, 1200]) {
      await page.setViewportSize({ width, height: 800 });
      await measured(page);
      const height = (await bar.boundingBox())?.height;
      expect.soft(height, `${path} at ${width}`).toBeLessThanOrEqual(52);
    }
    // Nothing is lost: what isn't in the row is in the menu, and all of it can be seen.
    await expect(more).toBeVisible();
    await more.click();
    const [button, menu] = [await more.boundingBox(), await folded.boundingBox()];
    if (!button || !menu) throw new Error('no menu under its button');
    expect
      .soft(Math.abs(menu.x + menu.width - (button.x + button.width)), `${path}: beside its button`)
      .toBeLessThan(1);
    expect.soft(menu.y - (button.y + button.height), `${path}: under its button`).toBeLessThan(12);
    for (const text of [...(path === 'planning' ? [utilization] : []), ...folding, ...plugins]) {
      await expect(shown(text)).toBeInViewport({ ratio: 1 });
    }
    await shown(t('ui.ics.subscribe')).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(more).toBeFocused();
    // With so little room that the row wraps, the menu still is all within it, each entry on one line.
    await page.setViewportSize({ width: 940, height: 800 });
    await measured(page);
    await more.click();
    const [row, small, list] = [await bar.boundingBox(), await more.boundingBox(), await folded.boundingBox()];
    if (!row || !small || !list) throw new Error('no menu in the row that wraps');
    expect.soft(list.x, `${path} at 940: from the row’s start`).toBeGreaterThanOrEqual(row.x);
    expect.soft(list.x + list.width, `${path} at 940: to its end`).toBeLessThanOrEqual(row.x + row.width);
    for (const entry of await folded.getByRole('button').all()) {
      const height = (await entry.boundingBox())?.height;
      expect.soft(height, `${path} at 940: ${await entry.textContent()}`).toBeLessThanOrEqual(small.height + 1);
    }
    await page.keyboard.press('Escape');
    if (path === 'planning') {
      // Each of these draws the timeline again and measures the row again: the keyboard's place stays.
      await page.setViewportSize({ width: 1000, height: 800 });
      await measured(page);
      const strip = folded.getByRole('button', { name: utilization, exact: true });
      await more.focus();
      await page.keyboard.press('Enter');
      const on = await strip.getAttribute('aria-pressed');
      await strip.focus();
      await page.keyboard.press('Enter');
      await expect(strip).toHaveCount(0);
      await measured(page);
      await expect(more).toBeFocused();
      await page.setViewportSize({ width: 990, height: 800 });
      await measured(page);
      await expect(more).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(strip).toHaveAttribute('aria-pressed', on === 'true' ? 'false' : 'true');
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
    }
    await page.setViewportSize({ width: 2000, height: 800 });
    for (const text of plugins) await expect(shown(text)).toBeVisible();
    await expect(more).toHaveCount(0);
  }
});

/** With a long name among them, which alone may be too much for the line. */
const OFF = ['Alexandra Müller-Lüdenscheidt', 'Ben Okafor', 'Cleo Rossi', 'Dan Berg', 'Emma Lindqvist'];

test('nobody who is off is cut off beside the Team calendar’s title, and naming all moves nothing', async ({
  page,
}, info) => {
  const language = info.project.name === 'german' ? 'de' : 'en';
  const t = textsOf(language);
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const organization = await germanOrganization(alice, `Off ${tagOf(language, info)}`, language, ZONE);
  await alice.app('POST', '/products/products.leave', { answers: {} }, organization);
  const workspace = await productWorkspace(alice, organization, 'products.leave');
  const types = await every<{ id: string; name: string }>(
    alice,
    `/booking-types?workspace_id=${workspace}&limit=100`,
    organization,
  );
  const sick = types.find((type) => type.name === (language === 'de' ? 'Krankheit' : 'Sick leave'));
  const today = todayIn(ZONE);
  const strips = [t('app.leave.calendar.today'), t('app.leave.calendar.nextWeek')];
  const main = page.getByRole('main');
  const phone = (page.viewportSize()?.width ?? 1400) < 600;
  const sizes = phone ? [page.viewportSize()] : [1280, 1440, 2520].map((width) => ({ width, height: 800 }));

  const off: string[] = [];
  const recorded = async (name: string) => {
    const person = await alice.library<{ id: string }>(
      'POST',
      '/plugins/products/people',
      { name, fields: {} },
      organization,
    );
    // Sick leave asks nobody. From today into next week, whatever day it is.
    const booking = {
      booking_type_id: sick?.id,
      start: startOfDay(today, ZONE),
      end: startOfDay(addDays(today, 15), ZONE),
      resources: [{ resource_id: person.id }],
    };
    await alice.library('POST', '/bookings', booking, organization);
    off.push(name);
  };
  for (const names of [OFF.slice(0, 1), OFF.slice(1)]) {
    for (const name of names) await recorded(name);
    for (const size of sizes) {
      if (size) await page.setViewportSize(size);
      await page.goto(`/o/${organization}/leave/calendar`);
      const before = await measured(page);
      const at = `${off.length} off, ${size?.width} px`;
      expect.soft(before.across, at).toBeLessThanOrEqual(0);
      // The notice that the reader isn't in People may take two lines there, the strips only one.
      if (!phone) expect.soft(before.top, at).toBeLessThanOrEqual(210);
      // With the room for it, whoever is off stands there with their leave.
      const roomy = size?.width === 2520 && off.length === 1;
      for (const title of strips) {
        const list = main.getByRole('list', { name: title });
        if (roomy) await expect(list).toBeVisible();
        if (await list.isVisible()) {
          // Everyone, in one line, and none of them under the page's button or out of the window.
          const cut = await list.evaluate((element) => {
            const buttons = document.querySelector('[data-page-actions]')?.getBoundingClientRect();
            const first = element.firstElementChild?.getBoundingClientRect();
            return [...element.children].flatMap((person) => {
              const { top, right } = person.getBoundingClientRect();
              const under = buttons && top < buttons.bottom && right > buttons.left;
              return top !== first?.top || right > innerWidth || under ? [person.textContent] : [];
            });
          });
          expect.soft(cut, `${title}, ${at}`).toEqual([]);
          await expect.soft(list.getByRole('listitem'), `${title}, ${at}`).toHaveCount(off.length);
          continue;
        }
        const button = main.getByRole('button', { name: `${title} ${off.length}`, exact: true });
        await expect(button, `${title}, ${at}`).toBeInViewport({ ratio: 1 });
        await button.click();
        const dialog = page.getByRole('dialog', { name: title, exact: true });
        for (const name of off) await expect(dialog.getByRole('listitem').filter({ hasText: name })).toBeVisible();
        expect.soft((await measured(page)).top, `${title}, ${at}`).toBe(before.top);
        await dialog.getByRole('button', { name: t('app.close'), exact: true }).click();
        await expect(dialog).toHaveCount(0);
        await expect(button).toBeFocused();
      }
    }
  }

  // One strip that can't be read leaves the other's button whole: what it is about, and how many.
  // The notice stands clear of the page's button, and in the window.
  await page.route('**/api/v1/plugins/products/locations*', (route) => route.abort());
  for (const size of phone ? sizes : [...[920, 1200, 1340].map((width) => ({ width, height: 800 })), ...sizes]) {
    if (size) await page.setViewportSize(size);
    await page.goto(`/o/${organization}/leave/calendar`);
    await expect(main.getByRole('button', { name: t('app.retry'), exact: true })).toBeVisible();
    const button = main.getByRole('button', { name: `${strips[0]} ${off.length}`, exact: true });
    await expect(button).toBeVisible();
    const out = await button.evaluate((element) => {
      const { right } = element.getBoundingClientRect();
      return [...element.children].filter((part) => part.getBoundingClientRect().right > right).length;
    });
    expect.soft(out, `${size?.width} px`).toBe(0);
    const hidden = await main.locator('.read-problem:visible').evaluate((notice) => {
      const button = document.querySelector('[data-page-actions]')?.getBoundingClientRect();
      const strip = notice.closest('section')?.getBoundingClientRect();
      return [notice, ...notice.querySelectorAll('button')].filter((part) => {
        const { top, right, bottom, left } = part.getBoundingClientRect();
        const under =
          button && right > button.left && left < button.right && bottom > button.top && top < button.bottom;
        return under || right > (strip?.right ?? 0) + 1 || right > innerWidth;
      }).length;
    });
    expect.soft(hidden, `the notice, ${size?.width} px`).toBe(0);
    expect.soft((await measured(page)).across, `${size?.width} px`).toBeLessThanOrEqual(0);
  }
});

for (const language of ['en', 'de'] as const) {
  test.describe(`on the narrowest phones, in ${language}`, () => {
    test.use({ locale: language === 'de' ? 'de-DE' : 'en-US' });

    test('a calendar’s and a list’s controls take two rows, and each page of Equipment’s its own', async ({
      page,
    }, info) => {
      test.skip((page.viewportSize()?.width ?? 1400) >= 600, 'a phone’s');
      const t = textsOf(language);
      await signIn(page, PEOPLE.alice, t);
      const name = `Narrowest ${tagOf(language, info)}`;
      const { organization, workspace } = await company(page, name, language);
      const pages = [
        [`w/${workspace}?view=calendar`, t('ui.toolbar')],
        [`w/${workspace}?view=list`, t('ui.toolbar')],
        ['equipment/calendar?show=calendar', t('app.equipment.plan.period')],
        ['equipment/calendar?show=timeline', t('app.equipment.plan.period')],
        ['equipment/all', t('app.equipment.plan.period')],
      ] as const;
      for (const width of [340, 320]) {
        await page.setViewportSize({ width, height: 740 });
        for (const [path, group] of pages) {
          await page.goto(`/o/${organization}/${path}`);
          const plan = await measured(page);
          expect.soft(plan.across, `${path} at ${width}`).toBeLessThanOrEqual(0);
          const first = page.getByRole('group', { name: group, exact: true });
          // The elements' own bar is the group; the pages' is what holds the group of the moves.
          const bar = path.startsWith('w/') ? first : first.locator('..');
          await expect(bar.locator('button').first()).toBeVisible(); // the plan has its place before it has its bar
          const parts = await bar.locator('button:visible, select:visible, h2:visible').evaluateAll((all) =>
            all.map((part) => {
              const { top, height } = part.getBoundingClientRect();
              return Math.round(top + height / 2);
            }),
          );
          const said = `${path} at ${width}: ${parts}`;
          expect.soft(parts.length, said).toBeGreaterThan(3);
          expect.soft(new Set(parts.map((middle) => Math.round(middle / 10))).size, said).toBeLessThanOrEqual(2);
        }
      }
    });

    test('Find & book’s sheet cuts no day and no time', async ({ page }, info) => {
      const viewport = page.viewportSize() ?? { width: 1400, height: 900 };
      test.skip(viewport.width >= 600, 'a phone’s');
      const t = textsOf(language);
      await signIn(page, PEOPLE.alice, t);
      const { organization } = await company(page, `Sheet ${tagOf(language, info)}`, language);
      await page.goto(`/o/${organization}/equipment`);
      await page.getByRole('button', { name: t('app.equipment.find.filters'), exact: true }).click();
      const sheet = page.getByRole('dialog', { name: t('app.equipment.find.search'), exact: true });
      const fields = sheet.locator('input[type="date"], input[type="time"]');
      await expect(fields).toHaveCount(4);
      for (const width of [360, 340, 320]) {
        await page.setViewportSize({ width, height: viewport.height });
        // How much more each would take than it has, laid out as wide as its text and its picker's button.
        const missing = await fields.evaluateAll((all) =>
          all.map((field) => {
            const whole = field.cloneNode(true) as HTMLInputElement;
            Object.assign(whole.style, { position: 'absolute', width: 'max-content', visibility: 'hidden' });
            field.after(whole);
            const more = whole.offsetWidth - (field as HTMLInputElement).offsetWidth;
            whole.remove();
            return more;
          }),
        );
        expect.soft(Math.max(...missing), `${width}: ${missing}`).toBeLessThanOrEqual(0);
      }
    });
  });
}
