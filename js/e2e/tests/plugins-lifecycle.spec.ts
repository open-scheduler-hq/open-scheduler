/**
 * How `<os-timeline>` lives with plugins (M4 spec §10.3): `GET /v1/plugins` failing, at first or on a locale switch,
 * and asked again on a reload; a `requires` the server lacks; the element taken off the page and put back, and its
 * registry swapped; a plugin's change while the user drags a bar; a host page that sets the element's `display`; and
 * buttons a plugin puts in a dialog. The contributions are registered from the page, into the registry the bundle
 * exports.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { bar, booking, box, center, open, PROJECTS_ROWS, showWorkspace, THIS_WEEK, treeRows } from './helpers';

const WITHOUT_UI = 'ui-plugins=off';
/** The bundle the page loads, which exports the registry `<os-timeline>` reads. */
const BUNDLE = '/elements/os-elements.js';
/** `GET /v1/plugins`, in any language; not the plugins' own routes under it. */
const PLUGINS = /\/v1\/plugins(\?|$)/;
const GERMAN_PLUGINS = /\/v1\/plugins\?locale=de/;

function ticketLines(page: Page): Locator {
  return page.locator('os-timeline .os-bar-extra');
}

function menuItem(page: Page, name: string): Locator {
  return page.locator('os-timeline .b-menu').getByRole('menuitem', { name, exact: true });
}

function dialog(page: Page): Locator {
  return page.locator('os-timeline dialog.os-dialog');
}

/** The console's warnings from now on. */
function warnings(page: Page): string[] {
  const seen: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning') seen.push(message.text());
  });
  return seen;
}

async function reload(page: Page): Promise<void> {
  await page.evaluate(() => (document.querySelector('os-timeline') as unknown as { reload(): Promise<void> }).reload());
}

/** Lets the page run its microtasks and paint twice. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

for (const failure of ['an error', 'a failed request'] as const) {
  test(`when GET /v1/plugins answers ${failure}, the timeline works without plugins, and a reload asks again`, async ({
    page,
  }) => {
    const warned = warnings(page);
    // The page's own first listing, which finds the plugins' UI modules after sign-in (M7 spec §3.1), goes through;
    // the element's reads fail.
    let listings = 0;
    await page.route(PLUGINS, (route) => {
      listings += 1;
      if (listings === 1) return route.continue();
      return failure === 'an error'
        ? route.fulfill({
            status: 500,
            contentType: 'application/problem+json',
            body: JSON.stringify({ code: 'internal', status: 500 }),
          })
        : route.abort();
    });
    await open(page, THIS_WEEK);
    await showWorkspace(page, 'Projects', PROJECTS_ROWS);
    const target = await bar(page, await booking(page, 'Projects', 'Project Zephyr'), 'Alice');
    await expect(target).toContainText('Allocation');
    await expect(ticketLines(page)).toHaveCount(0);
    await target.click({ button: 'right' });
    await expect(page.locator('os-timeline .b-menu')).toBeVisible();
    await expect(menuItem(page, 'Comments…')).toHaveCount(0);
    await page.keyboard.press('Escape');
    expect(warned.some((text) => text.includes('server’s plugins') || text.includes("server's plugins"))).toBe(true);

    await page.unroute(PLUGINS);
    const asked = page.waitForResponse((response) => PLUGINS.test(response.url()) && response.ok());
    await reload(page);
    await asked;
    await expect(ticketLines(page)).toHaveCount(4);
  });
}

test('a server without GET /v1/plugins (404) has none: nothing of them shows, and nothing is logged', async ({
  page,
}) => {
  const warned = warnings(page);
  await page.route(PLUGINS, (route) =>
    route.fulfill({
      status: 404,
      contentType: 'application/problem+json',
      body: JSON.stringify({ code: 'not_found', status: 404 }),
    }),
  );
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const target = await bar(page, await booking(page, 'Projects', 'Project Zephyr'), 'Alice');
  await expect(target).toContainText('Allocation');
  await expect(ticketLines(page)).toHaveCount(0);
  await target.click({ button: 'right' });
  await expect(page.locator('os-timeline .b-menu')).toBeVisible();
  await expect(menuItem(page, 'Comments…')).toHaveCount(0);
  // The built-ins need the server's csv and ics: the toolbar holds the element's own controls only.
  await expect(page.locator('os-timeline .os-toolbar-actions')).toBeHidden();
  expect(warned.filter((text) => text.includes('plugins'))).toEqual([]);
});

test('when the plugins’ texts fail to load on a locale switch, what plugins show stays, and a reload asks again', async ({
  page,
}) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  await expect(ticketLines(page)).toHaveCount(4);
  await page.route(GERMAN_PLUGINS, (route) => route.abort());
  const failed = page.waitForEvent('console', (message) => message.text().includes('plugins'));
  await page.locator('#locale').selectOption('de');
  await failed;
  await settle(page);
  await expect(page.locator('#who')).toHaveText('Angemeldet als Alice');
  await expect(ticketLines(page)).toHaveCount(4);
  const target = await bar(page, await booking(page, 'Projects', 'Project Zephyr'), 'Alice');
  await target.click({ button: 'right' });
  await expect(menuItem(page, 'Kommentare…')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.unroute(GERMAN_PLUGINS);
  const asked = page.waitForResponse((response) => GERMAN_PLUGINS.test(response.url()) && response.ok());
  await reload(page);
  await asked;
  await expect(ticketLines(page)).toHaveCount(4);
});

test('when the element moves to another API, the former one’s plugins go, even if the new one’s request fails', async ({
  page,
}) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  await expect(ticketLines(page)).toHaveCount(4);
  await page.route(PLUGINS, (route) => route.abort());
  const failed = page.waitForEvent('console', (message) => message.text().includes('plugins'));
  // The same API at an address of its own: to the element, another API.
  await page.evaluate(() => {
    const element = document.querySelector('os-timeline') as HTMLElement;
    element.setAttribute('api-base', new URL(element.getAttribute('api-base') ?? '', location.href).href);
  });
  await failed;
  await expect(treeRows(page)).toHaveText(PROJECTS_ROWS);
  await expect(ticketLines(page)).toHaveCount(0);
  await expect(page.locator('os-timeline .os-toolbar-actions')).toBeHidden();
});

test('a contribution that requires a plugin the server lacks doesn’t show; one whose plugin is there does', async ({
  page,
}) => {
  await open(page, `${THIS_WEEK}&${WITHOUT_UI}`);
  await page.evaluate(async (bundle) => {
    const { defaultRegistry: registry } = await import(bundle);
    registry.add('barText', { id: 'missing', plugin: 'test', requires: 'nope', render: () => 'never' });
    registry.add('barText', { id: 'present', plugin: 'test', requires: 'demo', render: () => 'with demo' });
  }, BUNDLE);
  const imaging = await bar(page, await booking(page, 'Lab equipment', 'Cell imaging'), 'Microscope 1');
  await expect(imaging.locator('.os-bar-extra')).toHaveText('with demo');
  await expect(ticketLines(page).filter({ hasText: 'never' })).toHaveCount(0);
});

test('off the page, the element lets go of its registry and an open dialog answers null; back, plugins show again', async ({
  page,
}) => {
  await open(page, `${THIS_WEEK}&${WITHOUT_UI}`);
  // A registry that counts who listens to it.
  await page.evaluate(async (bundle) => {
    const { createRegistry } = await import(bundle);
    const inner = createRegistry();
    const state = window as unknown as Record<string, unknown>;
    let listeners = 0;
    state.listeners = () => listeners;
    state.registry = {
      ...inner,
      subscribe(callback: () => void) {
        listeners++;
        const stop = inner.subscribe(callback);
        let listening = true;
        return () => {
          if (!listening) return;
          listening = false;
          listeners--;
          stop();
        };
      },
    };
    inner.add('messages', { id: 'test.en', plugin: 'test', locale: 'en', entries: { 'test.ask': 'Ask' } });
    inner.add('barText', { id: 'line', plugin: 'test', render: () => 'from the test registry' });
    inner.add('toolbarActions', {
      id: 'ask',
      plugin: 'test',
      label: 'test.ask',
      run: async (ctx: { dialog(options: unknown): Promise<string | null> }) => {
        state.answer = 'pending';
        state.answer = await ctx.dialog({
          title: 'Ask',
          body: 'Well?',
          actions: [{ id: 'ok', text: 'OK', primary: true }],
        });
      },
    });
    (document.querySelector('os-timeline') as unknown as { registry: unknown }).registry = state.registry;
  }, BUNDLE);
  const listeners = () => page.evaluate(() => (window as unknown as { listeners(): number }).listeners());
  const answer = () => page.evaluate(() => (window as unknown as { answer?: unknown }).answer);
  const ask = page.locator('os-timeline .os-toolbar').getByRole('button', { name: 'Ask' });
  await expect(ask).toBeVisible();
  await expect(ticketLines(page).first()).toHaveText('from the test registry');
  expect(await listeners()).toBe(1);

  await ask.click();
  await expect(dialog(page)).toBeVisible();
  await page.evaluate(() => {
    const element = document.querySelector('os-timeline') as HTMLElement;
    const state = window as unknown as Record<string, unknown>;
    state.element = element;
    state.parent = element.parentNode;
    state.next = element.nextSibling;
    element.remove();
  });
  await expect.poll(answer).toBeNull();
  expect(await listeners()).toBe(0);

  await page.evaluate(() => {
    const state = window as unknown as { element: HTMLElement; parent: Node; next: Node | null };
    state.parent.insertBefore(state.element, state.next);
  });
  await expect(ask).toBeVisible();
  await expect(ticketLines(page).first()).toHaveText('from the test registry');
  await expect(page.locator('os-timeline dialog')).toHaveCount(0);
  expect(await listeners()).toBe(1);

  // Back to the default registry, which holds only the built-in buttons here: the test registry's contributions go.
  await page.evaluate(() => {
    (document.querySelector('os-timeline') as unknown as { registry: unknown }).registry = null;
  });
  await expect(page.locator('os-timeline .os-toolbar-actions').getByRole('button')).toHaveText([
    'Export CSV',
    'Subscribe',
  ]);
  await expect(ticketLines(page)).toHaveCount(0);
  expect(await listeners()).toBe(0);
});

test('a plugin’s change while the user drags a bar shows once the bar is dropped', async ({ page }) => {
  await open(page, `${THIS_WEEK}&${WITHOUT_UI}`);
  const imaging = await bar(page, await booking(page, 'Lab equipment', 'Cell imaging'), 'Microscope 1');
  const from = await center(imaging);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y, { steps: 6 });
  await expect.poll(async () => (await center(imaging)).x - from.x).toBeGreaterThan(20); // the bar is on the move
  await page.evaluate(async (bundle) => {
    const { defaultRegistry: registry } = await import(bundle);
    registry.add('barText', { id: 'late', plugin: 'test', render: () => 'added during the drag' });
  }, BUNDLE);
  await settle(page);
  await expect(ticketLines(page)).toHaveCount(0); // the bars aren't rendered again under the user's hand
  await page.mouse.move(from.x, from.y, { steps: 6 }); // back where it was: the booking doesn't change
  await page.mouse.up();
  await expect(imaging.locator('.os-bar-extra')).toHaveText('added during the drag');
  await expect.poll(async () => Math.round((await center(imaging)).x - from.x)).toBe(0);
});

for (const display of ['block', 'inline-block', 'grid', 'flex'] as const) {
  test(`in a page that makes the element display: ${display}, the toolbar and the timeline stay inside it`, async ({
    page,
  }) => {
    await open(page, `${THIS_WEEK}&${WITHOUT_UI}`);
    await page.addStyleTag({ content: `os-timeline { display: ${display}; flex: none; height: 500px; }` });
    await page.evaluate(async (bundle) => {
      const { defaultRegistry: registry } = await import(bundle);
      registry.add('messages', { id: 'test.en', plugin: 'test', locale: 'en', entries: { 'test.export': 'Export' } });
      registry.add('toolbarActions', { id: 'export', plugin: 'test', label: 'test.export', run: () => undefined });
    }, BUNDLE);
    const toolbar = page.locator('os-timeline .os-toolbar');
    await expect(toolbar.getByRole('button', { name: 'Export', exact: true })).toBeVisible();
    await settle(page);
    const [element, bar_, timeline] = [
      await box(page.locator('os-timeline')),
      await box(toolbar),
      await box(page.locator('os-timeline .os-root')),
    ];
    expect(bar_.y).toBeGreaterThanOrEqual(element.y - 1);
    expect(bar_.height).toBeLessThan(60);
    expect(timeline.y).toBeGreaterThanOrEqual(bar_.y + bar_.height - 1);
    expect(timeline.y + timeline.height).toBeLessThanOrEqual(element.y + element.height + 1);
    expect(timeline.height).toBeGreaterThan(400);
    // Side to side too: as wide as the element, never as wide as Bryntum's rows, which are many screens wide.
    for (const part of [bar_, timeline]) {
      expect(part.x).toBeGreaterThanOrEqual(element.x - 1);
      expect(part.x + part.width).toBeLessThanOrEqual(element.x + element.width + 1);
      expect(part.width).toBeGreaterThan(element.width - 4);
    }
    // It still shows the week asked for.
    await expect(await bar(page, await booking(page, 'Lab equipment', 'Cell imaging'), 'Microscope 1')).toBeVisible();
  });
}

test('a button a plugin puts in a dialog runs its own handler and leaves the dialog open; Enter in a field answers', async ({
  page,
}) => {
  await open(page, `${THIS_WEEK}&${WITHOUT_UI}`);
  await page.evaluate(async (bundle) => {
    const { defaultRegistry: registry } = await import(bundle);
    const state = window as unknown as Record<string, unknown>;
    state.copies = 0;
    registry.add('messages', { id: 'test.en', plugin: 'test', locale: 'en', entries: { 'test.share': 'Share' } });
    registry.add('toolbarActions', {
      id: 'share',
      plugin: 'test',
      label: 'test.share',
      run: async (ctx: { dialog(options: unknown): Promise<string | null> }) => {
        const copy = document.createElement('button'); // no type: in a form, that would submit it
        copy.textContent = 'Copy';
        copy.addEventListener('click', () => {
          state.copies = (state.copies as number) + 1;
        });
        const name = document.createElement('input');
        name.setAttribute('aria-label', 'Name');
        state.answer = 'pending';
        state.answer = await ctx.dialog({
          title: 'Share',
          body: [copy, name],
          actions: [
            { id: 'cancel', text: 'Cancel' },
            { id: 'share', text: 'Share now', primary: true },
          ],
        });
      },
    });
  }, BUNDLE);
  const copies = () => page.evaluate(() => (window as unknown as { copies: number }).copies);
  await page.locator('os-timeline .os-toolbar').getByRole('button', { name: 'Share' }).click();
  await dialog(page).getByRole('button', { name: 'Copy' }).click();
  expect(await copies()).toBe(1);
  await settle(page);
  await expect(dialog(page)).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { answer: unknown }).answer)).toBe('pending');

  await dialog(page).getByRole('textbox', { name: 'Name' }).fill('Team');
  await dialog(page).getByRole('textbox', { name: 'Name' }).press('Enter');
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as unknown as { answer: unknown }).answer)).toBe('share');
  expect(await copies()).toBe(1); // Enter answered the dialog, not the plugin's button
});
