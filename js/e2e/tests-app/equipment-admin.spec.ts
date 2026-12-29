/**
 * Equipment & rooms' admin pages and the rooms' calendar (M10 spec §6.3), in an organization of its own in Germany,
 * once in English on a desktop and once in German on a phone. An equipment admin (the product's admin role, not the
 * organization's) adds a category and an item with a picture in the Catalogue, each in a dialog over it, which the
 * browser's Back closes, though not before it has asked about what was entered; downloads the category's CSV file and
 * imports it back with three more items, which a Place puts in a new group of the site (a dry run first: the
 * downloaded item unchanged, three new); opens that group's QR codes; gives a borrower a qualification for the
 * category; and sets a closed day in Settings' opening hours. A borrower then books a meeting room on Rooms: on the
 * desktop by drawing on the calendar, in the room's 15-minute steps (§1.4 item 4), and with "Book" (with a note, which
 * then names the booking there), on the phone with "Book" and the day and times picked in its dialog, opened before
 * the calendar is done. Every page speaks
 * of items, categories and sites (§9). Equipment is open all week, all day, without public holidays, and the bookings
 * are a week ahead, so the test doesn't depend on the day or the hour it runs.
 */
import { readFileSync } from 'node:fs';
import type { Browser, BrowserContextOptions, Locator, Page } from '@playwright/test';
import { openRowActions, rowMenuEntry } from './admin';
import { type Api, addDays, every, invite, PEOPLE, type Person, person, signedIn } from './api';
import { choose, dayField, expectChosen, expectDay, expectNoWords, setDay, setTime } from './controls';
import { planMenu } from './equipment-plan';
import { expect, problems, test, watch } from './fixtures';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

type T = ReturnType<typeof textsOf>;

const ZONE = 'Europe/Berlin';
const EQUIPMENT = 'products.equipment';
const ALL_DAY = [{ start: '00:00', end: '24:00' }];
const WEEK = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, ALL_DAY]));

/** A 1 × 1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** What the test names, in the organization's language; the pages' titles are the server's texts. */
const WORDS = {
  en: {
    category: 'Cameras',
    item: 'Camera X1',
    imported: ['Tripod 1', 'Tripod 2', 'Light kit'],
    group: 'Shelf B',
    room: 'Board room',
    note: 'Team sync',
    closed: 'Stocktaking',
    catalogue: 'Catalogue',
    qualifications: 'Qualifications',
    settings: 'Settings',
    rooms: 'Rooms',
  },
  de: {
    category: 'Kameras',
    item: 'Kamera X1',
    imported: ['Stativ 1', 'Stativ 2', 'Lichtset'],
    group: 'Regal B',
    room: 'Konferenzraum',
    note: 'Teamrunde',
    closed: 'Inventur',
    catalogue: 'Katalog',
    qualifications: 'Einweisungen',
    settings: 'Einstellungen',
    rooms: 'Räume',
  },
} as const;

/** The engine's words, which Equipment's pages never say (M10 spec §9); "booking" is Equipment's own. */
const ENGINE = /workspace|resource|arbeitsbereich|ressource|buchungstyp|buchungsart/i;
async function speaksEquipment(page: Page): Promise<void> {
  await expectNoWords(page, ENGINE);
}

/** A message with its `{name}` and `{name, number}` placeholders filled, which `textsOf` leaves as they are. */
function filled(message: string, values: Record<string, string | number>): string {
  return message.replace(/\{(\w+)(?:, number)?\}/g, (all, name: string) =>
    name in values ? String(values[name]) : all,
  );
}

/** A message's text up to its first placeholder. */
const lead = (t: T, key: string) => t(key).split('{')[0]?.trim() ?? '';

/** Today in `zone`, as `YYYY-MM-DD`. */
function todayIn(zone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(),
  );
}

/** An instant's day and time of day in `zone`, as `YYYY-MM-DD HH:MM`. */
function localIn(instant: string, zone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instant));
  const part = (type: string) => parts.find((found) => found.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}

interface Shop {
  organization: string;
  workspace: string;
  /** The top group Equipment's wizard made, by its name. */
  site: string;
  admin: Person;
  borrower: Person;
  room: string;
}

/**
 * An organization with Equipment, open every day all day and without public holidays, and a meeting room at its
 * site; an equipment admin (the product's admin role, in its workspace and in the organization) and a borrower.
 */
async function shop(alice: Api, tag: string, language: Language, room: string): Promise<Shop> {
  const organization = (await alice.app<{ id: string }>('POST', '/organizations', { name: `Equipment admin ${tag}` }))
    .id;
  await alice.app('PATCH', '/organization', { country: 'DE', region: 'BY', time_zone: ZONE, language }, organization);
  await alice.app('POST', `/products/${EQUIPMENT}`, { answers: {} }, organization);
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  const equipment = await library<{
    workspace_id: string;
    categories: { resource_type_id: string; preset: string }[];
  }>('GET', '/plugins/products/equipment');
  const workspace = equipment.workspace_id;
  const { calendar_id } = await library<{ calendar_id: string }>('PUT', '/plugins/products/equipment/hours', {
    weeks: [{ days: WEEK }],
  });
  await library('PATCH', `/calendars/${calendar_id}`, { holidays: [] });
  const nodes = await library<{ id: string; parent_id: string | null; resource_id: string | null; label: string }[]>(
    'GET',
    `/workspaces/${workspace}/nodes`,
  );
  const site = nodes.find((node) => node.parent_id === null && node.resource_id === null);
  if (!site) throw new Error('Equipment has no site');
  const rooms = equipment.categories.find((category) => category.preset === 'room');
  if (!rooms) throw new Error('Equipment has no meeting rooms');
  const made = await library<{ id: string }>('POST', '/plugins/products/equipment/items', {
    category_id: rooms.resource_type_id,
    name: room,
    parent_id: site.id,
  });

  const admin = person(`Ada-${tag}`);
  const borrower = person(`Bea-${tag}`);
  const adminId = await invite(alice, organization, admin);
  await invite(alice, organization, borrower);
  const roles = await every<{ id: string; external_id: string | null }>(alice, '/roles?limit=100', organization);
  for (const [key, scope] of [
    ['admin', workspace],
    ['admin:organization', null],
  ] as const) {
    const role = roles.find((found) => found.external_id === `product:${EQUIPMENT}:${key}`);
    if (!role) throw new Error(`no role ${key}`);
    await library('POST', '/role-assignments', {
      role_id: role.id,
      principal: { kind: 'user', id: adminId },
      workspace_id: scope,
    });
  }
  return { organization, workspace, site: site.label, admin, borrower, room: made.id };
}

/** Another person's browser, signed in, with the page's screen. */
async function pageOf(browser: Browser, options: BrowserContextOptions, who: Person, t: T): Promise<Page> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await watch(page);
  await signIn(page, who, t);
  return page;
}

/** The page's heading, which names its view where the views are in its address (the Catalogue's). */
const viewHeading = (page: Page) => page.getByRole('main').getByRole('heading', { level: 1 });

/** A status line that says `text`. */
const said = (scope: Page | Locator, text: string) => scope.getByRole('status').filter({ hasText: text });

/** An entry of the Catalogue's tree (its own line, without what is under it) whose name is `name`. */
function treeEntry(page: Page, name: string): Locator {
  return page.locator('[data-entry]').filter({
    has: page.locator('[data-name]').getByText(name, { exact: true }),
  });
}

/**
 * The Catalogue's tree on a phone (M10 spec §6.3): no entry wider than the screen, and each entry's actions (a group's
 * "Add an item inside" beside its menu) on one line, their words inside them. The message names the entries that don't.
 */
async function catalogueFits(page: Page): Promise<void> {
  const width = page.viewportSize()?.width ?? 0;
  const found = await page.evaluate((screen) => {
    const out = [...document.querySelectorAll('[data-entry]')].flatMap((entry) => {
      const name = entry.querySelector('[data-name]')?.textContent ?? '';
      const controls = [
        ...entry.querySelectorAll(':scope > div > a:not([data-name]), :scope > div > button[data-actions]'),
      ];
      const middles = controls.map((control) => {
        const box = control.getBoundingClientRect();
        return box.top + box.height / 2;
      });
      return [
        ...(entry.getBoundingClientRect().right > screen + 0.5 ? [`${name}: wider than the screen`] : []),
        ...(Math.max(...middles) - Math.min(...middles) > 1 ? [`${name}: its actions on more than one line`] : []),
        ...controls
          .filter((control) => control.scrollWidth > control.clientWidth || control.scrollHeight > control.clientHeight)
          .map((control) => `${name}: “${control.textContent}” is wider or higher than its button`),
      ];
    });
    return { scrolled: document.documentElement.scrollWidth, out };
  }, width);
  expect(found.out).toEqual([]);
  expect(found.scrolled).toBeLessThanOrEqual(width);
}

/**
 * Draws from `from` to `to` (hours of the day: 8.1 is six minutes past eight) on `day`'s column of the rooms' calendar,
 * which starts its day view at 7 AM.
 */
async function draw(page: Page, day: string, from: number, to: number): Promise<void> {
  const column = page.locator(`os-calendar .b-day-view-day-detail[data-date="${day}"]`);
  await expect(column).toBeVisible();
  const box = await column.boundingBox();
  if (!box) throw new Error(`no column for ${day}`);
  const at = (hour: number) => ({ x: box.x + box.width / 2, y: box.y + (hour * box.height) / 24 });
  const view = await column.evaluate((element) => {
    const content = element.closest('.b-day-view-day-content')?.getBoundingClientRect();
    return content ? { top: content.top, bottom: content.bottom } : null;
  });
  const [start, end] = [at(from), at(to)];
  if (view && (start.y < view.top || end.y > view.bottom)) {
    throw new Error(`${from}–${to} isn't in the calendar's view (${start.y}–${end.y} of ${view.top}–${view.bottom})`);
  }
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
}

const RUNS = [
  {
    title: 'in English on a desktop',
    language: 'en',
    use: { locale: 'en-US', viewport: { width: 1400, height: 800 }, hasTouch: false, isMobile: false },
  },
  {
    title: 'in German on a phone',
    language: 'de',
    use: { locale: 'de-DE', viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true },
  },
] as const;

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);

    test('Equipment: an admin keeps the catalogue, qualifications and opening hours; a room is booked', async ({
      page,
      browser,
      baseURL,
    }, info) => {
      // The desktop's run is Chromium's; WebKit runs the phone (mobile-safari).
      test.skip(run.language === 'en' && info.project.name !== 'chromium', 'the desktop runs in Chromium');
      test.slow();
      const language: Language = run.language;
      const t = textsOf(language);
      const words = WORDS[language];
      const desktop = run.language === 'en';
      // Unique per browser, try and repetition: the runs share one installation.
      const tag = `${language}-${info.project.name}${info.retry}-${info.repeatEachIndex}`;
      const alice = await signedIn(PEOPLE.alice);
      const made = await shop(alice, tag, language, words.room);
      const library = <R>(method: string, path: string, body?: unknown) =>
        alice.library<R>(method, path, body, made.organization);
      const base = `/o/${made.organization}/equipment`;
      const heading = (at: Page) => at.getByRole('heading', { level: 1 });
      const delimiter = language === 'de' ? ';' : ',';
      const today = todayIn(ZONE);
      const roomDay = addDays(today, 7);
      const closedDay = addDays(today, 30);

      // The equipment admin adds a category on the Catalogue.
      await signIn(page, made.admin, t);
      await page.goto(`${base}/catalogue`);
      await expect(heading(page)).toHaveText(words.catalogue);
      await expect(treeEntry(page, made.site)).toBeVisible();
      await speaksEquipment(page);
      await page.getByRole('link', { name: t('app.equipment.catalogue.addCategory'), exact: true }).click();
      const newCategory = page.getByRole('dialog', { name: t('app.equipment.admin.newCategory'), exact: true });
      await newCategory.getByLabel(t('app.equipment.catalogue.name'), { exact: true }).fill(words.category);
      await choose(
        newCategory.getByLabel(t('app.equipment.catalogue.kind'), { exact: true }),
        t('app.equipment.catalogue.kind.loan'),
      );
      await speaksEquipment(page);
      await newCategory.getByRole('button', { name: t('app.equipment.catalogue.createCategory'), exact: true }).click();
      await expect(newCategory).toHaveCount(0);
      await expect(page).toHaveURL(`${base}/catalogue`);
      await expect(said(page, t('app.equipment.catalogue.categoryAdded', { name: words.category }))).toBeVisible();
      await expect(page.getByRole('link', { name: words.category, exact: true })).toBeFocused();

      // An item of it with a picture, at the site.
      await page.getByRole('link', { name: t('app.equipment.catalogue.addItem'), exact: true }).click();
      const newItem = page.getByRole('dialog', { name: t('app.equipment.admin.newItem'), exact: true });
      const create = newItem.getByRole('button', { name: t('app.equipment.catalogue.createItem'), exact: true });
      await expect(create).toBeInViewport({ ratio: 1 });
      await newItem.getByLabel(t('app.equipment.catalogue.name'), { exact: true }).fill(words.item);
      // Back would close it, and asks first.
      await page.goBack();
      await expect(newItem).toContainText(t('app.discard.question'));
      await newItem.getByRole('button', { name: t('app.discard.no'), exact: true }).click();
      await expect(page).toHaveURL(`${base}/catalogue?item=new`);
      await page.goBack();
      await newItem.getByRole('button', { name: t('app.discard.yes'), exact: true }).click();
      await expect(newItem).toHaveCount(0);
      await expect(page).toHaveURL(`${base}/catalogue`);
      await page.goForward();
      await expect(newItem.getByLabel(t('app.equipment.catalogue.name'), { exact: true })).toHaveValue('');
      await choose(newItem.getByLabel(t('app.equipment.catalogue.category'), { exact: true }), words.category);
      await newItem.getByLabel(t('app.equipment.catalogue.name'), { exact: true }).fill(words.item);
      await choose(newItem.getByLabel(t('app.equipment.catalogue.place'), { exact: true }), made.site);
      const picker = newItem.locator('.custom-fields .os-image-field');
      await picker
        .getByLabel(t('ui.form.image_choose'), { exact: true })
        .setInputFiles({ name: 'camera.png', mimeType: 'image/png', buffer: PNG });
      await expect(picker.locator('img')).toHaveAttribute('src', /^blob:/);
      await speaksEquipment(page);
      // The buttons stay in view, however far down the form is.
      await expect(create).toBeInViewport({ ratio: 1 });
      await create.click();
      await expect(newItem).toHaveCount(0);
      await expect(said(page, t('app.equipment.catalogue.added', { name: words.item }))).toBeVisible();
      await expect(page.getByRole('link', { name: words.item, exact: true })).toBeFocused();
      const items = await every<{ id: string; name: string; external_id: string | null; fields: { image?: unknown } }>(
        alice,
        '/resources?limit=100',
        made.organization,
      );
      const camera = items.find((item) => item.name === words.item);
      expect(typeof camera?.fields.image).toBe('string');
      expect(camera?.external_id).toMatch(/^eq-[0-9a-f]{10}$/);

      // The tree shows it at the site with its picture.
      const cameraEntry = page.locator('[data-entry]').filter({
        has: page.getByRole('link', { name: words.item, exact: true }),
      });
      await expect(cameraEntry.locator('img')).toHaveAttribute('src', /^blob:/);
      await expect(cameraEntry).toContainText(words.category);

      // The category's file downloads, with the item in it.
      const categories = page.getByRole('table', { name: t('app.equipment.catalogue.categories'), exact: true });
      const categoryRow = categories
        .getByRole('row')
        .filter({ has: page.getByRole('link', { name: words.category, exact: true }) });
      const downloading = page.waitForEvent('download');
      await (await rowMenuEntry(categoryRow, t('app.equipment.csv.download'))).click();
      const download = await downloading;
      await expect(page.getByRole('menu')).toHaveCount(0);
      expect(download.suggestedFilename()).toBe(`${words.category}.csv`);
      const file = readFileSync(await download.path(), 'utf8').replace(/^﻿/, '');
      const lines = file.split('\r\n').filter((line) => line !== '');
      const own = ['id', 'name', 'place', 'capacity', 'description'].map((key) => t(`app.equipment.csv.${key}`));
      expect(lines[0]?.startsWith(own.join(delimiter))).toBe(true);
      expect(lines).toHaveLength(2);
      expect(lines[1]).toBe(
        [camera?.external_id, words.item, made.site, '1', ''].join(delimiter) +
          delimiter.repeat((lines[0]?.split(delimiter).length ?? 0) - own.length),
      );

      // It comes back with three more items, which a Place puts in a new group of the site: a dry run, then the import.
      const width = lines[0]?.split(delimiter).length ?? 0;
      const place = `${made.site} / ${words.group}`;
      const added = words.imported.map((name, index) =>
        ['', name, place, String(index + 1), '', ...Array(width - 5).fill('')].join(delimiter),
      );
      const upload = `${[...lines, ...added].join('\r\n')}\r\n`;
      await (await rowMenuEntry(categoryRow, t('app.equipment.catalogue.importCsv'))).click();
      await expect(viewHeading(page)).toHaveText(t('app.equipment.admin.import'));
      await page
        .getByLabel(t('app.import.file'), { exact: true })
        .setInputFiles({ name: 'items.csv', mimeType: 'text/csv', buffer: Buffer.from(upload) });
      await expect(page.getByRole('heading', { name: t('app.import.columnsStep'), exact: true })).toBeVisible();
      await speaksEquipment(page);
      await page.getByRole('button', { name: t('app.import.check'), exact: true }).click();
      await expect(page.getByRole('heading', { name: t('app.import.checkStep'), exact: true })).toBeVisible();
      await expect(
        said(page, filled(t('app.equipment.import.summary'), { create: 3, update: 0, unchanged: 1 })),
      ).toBeVisible();
      const checked = page.getByRole('table', { name: t('app.import.rows'), exact: true });
      await expect(checked.getByRole('row').filter({ hasText: words.item })).toContainText(
        t('app.import.outcome.unchanged'),
      );
      for (const name of words.imported) {
        await expect(checked.getByRole('row').filter({ hasText: name })).toContainText(t('app.import.outcome.create'));
      }
      await speaksEquipment(page);
      await page.getByRole('button', { name: t('app.import.apply'), exact: true }).click();
      await expect(said(page, filled(t('app.import.done'), { added: 3, changed: 0 }))).toBeVisible();

      // The new group holds them, in the file's order; its QR codes print one per item.
      await page.getByRole('link', { name: t('app.equipment.import.back'), exact: true }).click();
      const group = treeEntry(page, words.group);
      await expect(group).toBeVisible();
      // The group's own line and the lines under it: its list entry.
      await expect(group.locator('xpath=..').locator('[data-name]')).toHaveText([words.group, ...words.imported]);
      const pair = page.locator('[data-entry]').filter({
        has: page.getByRole('link', { name: words.imported[1], exact: true }),
      });
      await expect(pair).toContainText(filled(t('app.equipment.catalogue.units'), { count: 2 }));
      // On a phone each entry and its actions fit the screen, its actions on one line, the group's open menu too.
      if (!desktop) await catalogueFits(page);
      await openRowActions(group);
      const groupMenu = group.getByRole('button', { name: t('app.admin.actionsFor', { name: words.group }) });
      if (!desktop) {
        const shown = page.locator(`[id="${await groupMenu.getAttribute('aria-controls')}"]`);
        const panel = (await shown.boundingBox()) ?? { x: -1, width: 0 };
        expect(panel.x, JSON.stringify(panel)).toBeGreaterThanOrEqual(0);
        expect(panel.x + panel.width, JSON.stringify(panel)).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
      }
      // Rename opens a dialog, whose field takes the focus (Safari gives a clicked button none, so the menu never had
      // it to lose); Cancel gives the focus back to the menu, which has closed.
      await group.getByRole('button', { name: t('app.equipment.catalogue.rename'), exact: true }).click();
      const newName = page.getByLabel(t('app.equipment.catalogue.newName', { name: words.group }), { exact: true });
      await expect(newName).toBeVisible();
      await expect(newName).toBeFocused();
      await page
        .getByRole('dialog', { name: t('app.equipment.catalogue.rename'), exact: true })
        .getByRole('button', { name: t('app.cancel'), exact: true })
        .click();
      await expect(groupMenu).toBeFocused();
      await expect(groupMenu).toHaveAttribute('aria-expanded', 'false');
      await openRowActions(group);
      await group.getByRole('link', { name: t('app.equipment.catalogue.qr'), exact: true }).click();
      await expect(viewHeading(page)).toHaveText(t('app.equipment.admin.qr'));
      const codes = page.locator('.qr-sheet figure');
      await expect(codes.locator('.qr-name')).toHaveText([...words.imported]);
      const nodes = await library<{ id: string; label: string }[]>('GET', `/workspaces/${made.workspace}/nodes`);
      const groupNode = nodes.find((node) => node.label === words.group);
      await expect(page).toHaveURL(new RegExp(`[?&]qr=${groupNode?.id}`));
      await expectChosen(page.getByLabel(t('app.equipment.qr.part'), { exact: true }), {
        value: groupNode?.id ?? 'none',
      });
      await speaksEquipment(page);

      // The borrower is given a qualification for the category.
      await page.goto(`${base}/qualifications`);
      await expect(heading(page)).toHaveText(words.qualifications);
      await page.getByRole('button', { name: t('app.equipment.qualifications.give'), exact: true }).click();
      const give = page.getByRole('dialog', { name: t('app.equipment.qualifications.give') });
      await give.getByRole('combobox', { name: t('app.equipment.qualifications.person') }).fill(made.borrower.name);
      await page.getByRole('option', { name: made.borrower.name, exact: true }).click();
      await choose(give.getByLabel(t('app.equipment.qualifications.qualifiedFor'), { exact: true }), words.category);
      await give.getByRole('button', { name: t('app.equipment.qualifications.giveSubmit'), exact: true }).click();
      await expect(give).toHaveCount(0);
      await expect(
        said(page, t('app.equipment.qualifications.given', { person: made.borrower.name, what: words.category })),
      ).toBeVisible();
      const all = page.getByRole('table', { name: t('app.equipment.qualifications.all'), exact: true });
      const given = all.getByRole('row').filter({ hasText: made.borrower.name });
      await expect(given).toContainText(words.category);
      await expect(given).toContainText(t('app.equipment.qualifications.noEnd'));
      await speaksEquipment(page);

      // A closed day in Settings' opening hours.
      await page.goto(`${base}/settings`);
      await expect(heading(page)).toHaveText(words.settings);
      const hours = page.getByRole('region', { name: t('app.equipment.settings.hours'), exact: true });
      await hours.getByRole('button', { name: t('app.equipment.settings.addClosedDay'), exact: true }).click();
      const closed = hours.getByRole('group', { name: t('app.equipment.settings.closedDay', { n: 1 }), exact: true });
      await setDay(closed.getByLabel(t('app.equipment.settings.firstDay'), { exact: true }), closedDay);
      await closed.getByLabel(t('app.equipment.settings.dayName'), { exact: true }).fill(words.closed);
      await speaksEquipment(page);
      await hours
        .getByRole('form', { name: t('app.equipment.settings.hours'), exact: true })
        .getByRole('button', { name: t('app.save'), exact: true })
        .click();
      await expect(said(hours, t('app.admin.saved'))).toBeVisible();
      const stored = await library<{ exceptions: { start_date: string; end_date: string; name: string | null }[] }>(
        'GET',
        '/plugins/products/equipment/hours',
      );
      expect(stored.exceptions).toEqual([
        expect.objectContaining({ start_date: closedDay, end_date: closedDay, name: words.closed }),
      ]);
      await page.reload();
      await expectDay(
        page
          .getByRole('group', { name: t('app.equipment.settings.closedDay', { n: 1 }), exact: true })
          .getByLabel(t('app.equipment.settings.firstDay'), { exact: true }),
        closedDay,
      );

      // The borrower books the meeting room a week ahead on Rooms.
      const ben = await pageOf(browser, { ...run.use, baseURL }, made.borrower, t);
      // No waiting for the calendar: a dialog opened while it and the plugins' texts still come must stay open.
      await ben.goto(`${base}/calendar`);
      await expect(heading(ben)).toHaveText(words.rooms);
      await expectChosen(ben.getByLabel(t('app.equipment.rooms.room'), { exact: true }), { value: made.room });
      await speaksEquipment(ben);
      const bookButton = ben
        .getByRole('main')
        .getByRole('button', { name: t('app.equipment.rooms.book'), exact: true });
      const dialog = ben.getByRole('dialog', { name: t('app.equipment.book.title', { name: words.room }) });
      const book = async () => {
        await expect(dialog.getByRole('status')).not.toContainText(lead(t, 'app.equipment.book.checking'));
        await dialog.getByRole('button', { name: t('app.equipment.book.submit'), exact: true }).click();
        await expect(dialog).toHaveCount(0);
        await expect(said(ben, t('app.equipment.find.booked', { name: words.room }))).toBeVisible();
      };
      const wanted: string[] = [];
      if (desktop) {
        // A week on: 08:18–08:42 drawn on its first day books the room in its category's 15-minute steps, the start
        // rounded down and the end up: 08:15–08:45 (an hour's steps would make it 08:00–09:00). Then "Book", which
        // starts at 9 on the day shown, for an hour.
        await ben.getByRole('button', { name: t('app.equipment.plan.forward'), exact: true }).click();
        await expect(ben).toHaveURL(new RegExp(`date=${roomDay}`));
        // The week may still scroll to its first open hour while it is drawn on: then what was drawn is another time.
        await expect(async () => {
          if (await dialog.isVisible()) await ben.keyboard.press('Escape');
          await expect(dialog).toHaveCount(0, { timeout: 1_000 });
          await draw(ben, roomDay, 8.3, 8.7);
          await expect(dialog).toBeVisible({ timeout: 1_000 });
          await expect(dialog).toContainText('8:15 – 8:45', { timeout: 1_000 });
        }).toPass({ timeout: 30_000 });
        await book();
        wanted.push(`${roomDay} 08:15–08:45`);
        await bookButton.click();
        await expectDay(dayField(dialog, t('app.equipment.book.day')), roomDay);
        await expectDay(dialog.getByLabel(t('app.equipment.book.from'), { exact: true }), '09:00');
        await dialog.getByLabel(t('app.equipment.book.note'), { exact: true }).fill(words.note);
        await book();
        wanted.push(`${roomDay} 09:00–10:00`);
        // Each booking says what it is for: its note, else whom it is for.
        const entries = ben.locator('os-calendar .b-cal-event-wrap');
        await expect(entries).toHaveCount(2);
        await expect(entries.filter({ hasText: words.note })).toHaveCount(1);
        await expect(entries.filter({ hasText: made.borrower.name })).toHaveCount(1);
      } else {
        // The phone's way: "Book", with the day and the times picked in the dialog.
        await bookButton.click();
        await setDay(dayField(dialog, t('app.equipment.book.day')), roomDay);
        await setTime(dialog.getByLabel(t('app.equipment.book.from'), { exact: true }), '10:00');
        await setTime(dialog.getByLabel(t('app.equipment.book.to'), { exact: true }), '11:00');
        await book();
        wanted.push(`${roomDay} 10:00–11:00`);
      }
      // Of the plugins' toolbar buttons only the file and the feed are here, in one menu beside "Book".
      await expect(ben.locator('os-calendar .b-day-view-day-detail').first()).toBeVisible();
      await expect(ben.locator('[data-page-actions] button')).toHaveText(['', t('app.equipment.rooms.book')]);
      await planMenu(ben, t)?.click();
      await expect(ben.getByRole('menuitem')).toHaveText([t('ui.csv.export'), t('ui.ics.subscribe')]);
      await ben.keyboard.press('Escape');
      await expect(ben.getByRole('menu')).toHaveCount(0);
      await speaksEquipment(ben);
      const bookings = await library<{ items: { start: string; end: string; status: string }[] }>(
        'GET',
        `/bookings?resource_id=${made.room}&from=${addDays(roomDay, -1)}T00:00:00Z&to=${addDays(roomDay, 2)}T00:00:00Z`,
      );
      const span = (booking: { start: string; end: string }) =>
        `${localIn(booking.start, ZONE)}–${localIn(booking.end, ZONE).slice(11)}`;
      expect(bookings.items.map(span).sort()).toEqual(wanted);
      for (const booking of bookings.items) expect(booking.status).toBe('confirmed');

      expect(problems(ben)).toEqual([]);
      await ben.context().close();
      await alice.request.dispose();
    });
  });
}
