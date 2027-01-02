/**
 * A Gantt plan's marked periods, and its rows' menu (M12 spec §4.4, §5.1), in English on a desktop and in German on a
 * phone: a period is added, seen on the chart, in the list and by somebody else at once, changed, deleted and brought
 * back. A group is parked from its row's menu, which moves the plan's end, and one undo brings both back. On a desktop
 * all of the menu works with the keyboard alone, and for several chosen rows; on a phone a finger that is held opens it.
 * In a long list what was done stays in sight while it scrolls.
 */
import type { Locator, Page } from '@playwright/test';
import { type Api, asPerson, invite, PEOPLE, personFor } from './api';
import { dayField, setDay } from './controls';
import { expect, test } from './fixtures';
import { germanOrganization, pageOf, RUNS, tagOf } from './products';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

const PLANS = '/plugins/products/gantt/plans';

interface Plan {
  id: string;
  last_day: string;
  tasks: { id: string; name: string; version: number; parked: boolean }[];
  periods: { name: string; color: string | null; start: string; last_day: string }[];
}

/** An organization of Alice's with a plan from March 1 to 12, 2027: a group with two tasks, then one of its own. */
async function planned(alice: Api, name: string, language: Language) {
  const organization = await germanOrganization(alice, name, language, 'Europe/Berlin');
  await alice.app('POST', '/products/products.gantt', { answers: {} }, organization);
  const library = <T>(method: string, path: string, body?: unknown) =>
    alice.library<T>(method, `${PLANS}${path}`, body, organization);
  const { id } = await library<Plan>('POST', '', {
    name: 'Relaunch',
    unit: 'day',
    access: 'open',
    start: '2027-03-01',
  });
  const ids = {
    Build: crypto.randomUUID(),
    Dig: crypto.randomUUID(),
    Pour: crypto.randomUUID(),
    Paint: crypto.randomUUID(),
  };
  const add = (task: keyof typeof ids, more: object) => ({ op: 'task.add', id: ids[task], name: task, ...more });
  const operations = [
    add('Build', {}),
    add('Dig', { parent_id: ids.Build, duration: 3 }),
    add('Pour', { parent_id: ids.Build, duration: 12 }),
    add('Paint', { duration: 5 }),
  ];
  await library('POST', `/${id}/changes`, { id: crypto.randomUUID(), operations });
  return {
    organization,
    address: `/o/${organization}/gantt?plan=${id}`,
    ids,
    read: () => library<Plan>('GET', `/${id}`),
    change: (operations: object[]) => library('POST', `/${id}/changes`, { id: crypto.randomUUID(), operations }),
  };
}

const row = (page: Page, name: string) =>
  page.locator('tr[data-row]').filter({ has: page.getByRole('button', { name, exact: true }) });
const bar = (page: Page, id: string) => page.locator(`os-gantt .b-gantt-task-wrap[data-task-id="${id}"]`).first();
const cell = (page: Page, id: string) =>
  page.locator(`os-gantt .b-grid-sub-grid-locked .b-grid-row[data-id="${id}"] [data-column="osg-name"]`);
/** The page is no wider than its window. */
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

/** A finger on `target` for `ms`: as the browser itself reports it in Chromium, and with events of ours elsewhere. */
async function hold(page: Page, target: Locator, ms: number): Promise<void> {
  const box = await target.boundingBox();
  if (!box) throw new Error('not drawn');
  const at = { x: box.x + Math.min(20, box.width / 2), y: box.y + box.height / 2 };
  if (page.context().browser()?.browserType().name() !== 'chromium') {
    const send = (type: string) =>
      target.dispatchEvent(type, {
        ...{ pointerType: 'touch', pointerId: 7, isPrimary: true, bubbles: true, cancelable: true, composed: true },
        ...{ clientX: at.x, clientY: at.y },
      });
    await send('pointerdown');
    await page.waitForTimeout(ms);
    await send('pointerup');
    await send('click');
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
  await page.waitForTimeout(ms);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);
    const t = textsOf(run.language);
    const phone = run.use.isMobile;
    const view = (page: Page, name: 'chart' | 'list') =>
      page.getByRole('button', { name: t(`app.gantt.plan.${name}`), exact: true }).click();

    test('a period is added, seen by everybody at once, changed, deleted and brought back', async ({
      page,
      browser,
    }, info) => {
      test.setTimeout(120_000);
      await signIn(page, PEOPLE.alice, t);
      const alice = await asPerson(page);
      const plan = await planned(alice, `Periods ${tagOf(run.language, info)}`, run.language);
      const bob = personFor('bob', info.retry);
      await invite(alice, plan.organization, bob);
      const theirs = await pageOf(browser, run.use, bob, t);
      await theirs.goto(`${plan.address}&view=list`);
      await expect(theirs.getByRole('button', { name: 'Paint', exact: true })).toBeVisible();
      const line = (who: Page) => who.locator('main [data-periods]');
      await expect(line(theirs)).toHaveCount(0);

      await page.goto(`${plan.address}&view=chart`);
      const dialog = page.getByRole('dialog');
      const title = (name: string) => dialog.getByRole('heading', { level: 2, name, exact: true });
      const press = (code: string, params = {}) =>
        dialog.getByRole('button', { name: t(code, params), exact: true }).click();
      await page.getByRole('button', { name: t('app.gantt.plan.moreFor', { name: 'Relaunch' }) }).click();
      await page.getByRole('menuitem', { name: t('gantt.periods'), exact: true }).click();
      await expect(dialog).toContainText(t('app.gantt.periods.about', { tasks: t('app.gantt.word.tasks') }));
      await press('app.gantt.periods.add');
      await expect(title(t('app.gantt.periods.add'))).toBeVisible();
      await dialog.getByLabel(t('app.gantt.plans.name')).fill('Messe');
      await setDay(dayField(dialog, t('app.gantt.periods.from')), '2027-03-04');
      await setDay(dayField(dialog, t('app.gantt.periods.to')), '2027-03-06');
      await press('app.gantt.task.addIt');
      await expect(title(t('gantt.periods'))).toBeVisible();
      expect((await plan.read()).periods).toMatchObject([
        { name: 'Messe', color: null, start: '2027-03-04', last_day: '2027-03-06' },
      ]);

      // Behind the dialog it is on the chart; the other person, who may only look, reads it in their list.
      await expect(page.locator('os-gantt .osg-period')).toHaveCount(1);
      const days = run.language === 'de' ? /Messe 04\.\s?–\s?06\.03\.2027/ : /Messe Mar 4\s?–\s?6, 2027/;
      await expect(line(theirs)).toContainText(days);
      await expect(line(theirs).getByRole('button')).toHaveCount(0);

      await press('app.gantt.periods.edit', { name: 'Messe' });
      await setDay(dayField(dialog, t('app.gantt.periods.to')), '2027-03-08');
      await press('app.save');
      await expect(title(t('gantt.periods'))).toBeVisible();
      await expect(line(theirs)).toContainText(run.language === 'de' ? '08.03.2027' : '8, 2027');

      await press('app.gantt.periods.delete', { name: 'Messe' });
      await expect(dialog.getByText(t('app.gantt.periods.deleted', { name: 'Messe' })).first()).toBeVisible();
      await expect(line(theirs)).toHaveCount(0);
      // The sentence goes with the reader when they close the dialog, its "Undo" too.
      await dialog
        .locator('.actions')
        .getByRole('button', { name: t('app.close') })
        .click();
      await expect(dialog).toBeHidden();
      const said = page
        .locator('main .MuiAlert-root')
        .filter({ hasText: t('app.gantt.periods.deleted', { name: 'Messe' }) });
      await said.getByRole('button', { name: t('app.gantt.plan.undo'), exact: true }).click();
      await expect(line(theirs)).toContainText('Messe');

      await view(page, 'list');
      await expect(line(page)).toContainText('Messe');
      await line(page)
        .getByRole('button', { name: t('app.gantt.periods.editAll') })
        .click();
      await expect(title(t('gantt.periods'))).toBeVisible();
      expect(await fits(page)).toBe(true);
      await page.goto(`${plan.address}&view=history`);
      await expect(page.locator('main')).toContainText(
        run.language === 'de' ? 'Zeitraum „Messe“ hinzugefügt: 04.' : 'Added the period “Messe”: Mar 4',
      );
      await theirs.context().close();
    });

    test('a group is parked from its menu, which moves the plan’s end, and one undo brings it back', async ({
      page,
    }, info) => {
      test.setTimeout(120_000);
      await signIn(page, PEOPLE.alice, t);
      const plan = await planned(await asPerson(page), `Parked ${tagOf(run.language, info)}`, run.language);
      expect((await plan.read()).last_day).toBe('2027-03-12');
      const german = run.language === 'de';
      const count = page.getByRole('button', { name: german ? '2 Aufgaben zurückgestellt' : '2 tasks parked' });
      const park = page.getByRole('menuitem', { name: t('app.gantt.menu.park'), exact: true });

      await page.goto(`${plan.address}&view=chart`);
      await expect(bar(page, plan.ids.Build)).toBeVisible();
      if (phone) {
        await hold(page, bar(page, plan.ids.Build), 800);
        // The finger that opened it has left, and the menu is still there.
        await page.waitForTimeout(300);
        await expect(park).toBeVisible();
        await park.tap();
      } else {
        await bar(page, plan.ids.Build).click({ button: 'right' });
        await park.click();
      }
      const moved = german
        ? '„Build“ zurückgestellt. Der Plan endet jetzt am 05.03.2027, 7 Tage früher.'
        : 'Parked “Build”. The plan now ends on Mar 5, 2027, 7 days earlier.';
      const said = page.locator('main .MuiAlert-root').filter({ hasText: '7 ' });
      await expect(said).toContainText(moved);
      await expect(count).toBeVisible();
      expect(await fits(page)).toBe(true);
      await expect(page.locator(`os-gantt .b-gantt-task-wrap[data-task-id="${plan.ids.Dig}"]`)).toHaveCount(0);
      await said.getByRole('button', { name: t('app.gantt.plan.undo'), exact: true }).click();
      await expect(bar(page, plan.ids.Dig)).toBeVisible();
      await expect(count).toHaveCount(0);
      expect((await plan.read()).last_day).toBe('2027-03-12');

      // The same from a row's button in the list; what is in the group offers to bring that back.
      await view(page, 'list');
      const more = (name: string) =>
        row(page, name).getByRole('button', { name: t('app.gantt.plan.moreFor', { name }) });
      await more('Build').click();
      await park.click();
      await expect(said).toContainText(moved);
      await expect(more('Build')).toBeFocused();
      await more('Dig').click();
      await expect(page.getByRole('menu')).toContainText(t('app.gantt.menu.parkedWith', { name: 'Build' }));
      await page.getByRole('menuitem', { name: t('app.gantt.menu.backGroup', { name: 'Build' }) }).click();
      await expect(count).toHaveCount(0);
      expect((await plan.read()).last_day).toBe('2027-03-12');
      expect(await fits(page)).toBe(true);
    });

    test('in a long list what was done stays in sight, and covers nothing that has the focus', async ({
      page,
    }, info) => {
      test.setTimeout(120_000);
      await signIn(page, PEOPLE.alice, t);
      const plan = await planned(await asPerson(page), `Long ${tagOf(run.language, info)}`, run.language);
      const names = Array.from({ length: 60 }, (_, n) => `Step ${n + 1}`);
      await plan.change(names.map((name) => ({ op: 'task.add', id: crypto.randomUUID(), name, duration: 1 })));
      await page.goto(`${plan.address}&view=list`);
      const more = (name: string) =>
        row(page, name).getByRole('button', { name: t('app.gantt.plan.moreFor', { name }), exact: true });
      await more('Step 50').click();
      await page.getByRole('menuitem', { name: t('app.gantt.menu.park'), exact: true }).click();
      const said = page.locator('main .MuiAlert-root').filter({ hasText: /[“„]Step 50[”“]/ });
      const undo = said.getByRole('button', { name: t('app.gantt.plan.undo'), exact: true });
      await expect(undo).toBeInViewport({ ratio: 1 });
      await expect(more('Step 50')).toBeFocused();

      // Right under the header, wherever one scrolls to.
      const edges = () =>
        page.evaluate(() => {
          const edge = (part: Element | null | undefined) => part?.getBoundingClientRect() ?? new DOMRect();
          const sentence = [...document.querySelectorAll('main .MuiAlert-root')].at(-1);
          const active = document.activeElement;
          return {
            header: edge(document.querySelector('header')).bottom,
            top: edge(sentence).top,
            bottom: edge(sentence).bottom,
            focused: sentence?.contains(active) ? Number.POSITIVE_INFINITY : edge(active).top,
            row: Boolean(active?.closest('tr[data-row]')),
            scrolled: window.scrollY,
          };
        });
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await expect.poll(async () => (await edges()).scrolled).toBeGreaterThan(400);
      const end = await edges();
      expect(end.top).toBeGreaterThanOrEqual(end.header);
      expect(end.top - end.header).toBeLessThan(24);

      // Back up with the keyboard: what has the focus is never under it.
      await more('Step 60').focus();
      for (let n = 0; n < 50; n += 1) {
        await page.keyboard.press('Shift+Tab');
        const { focused, bottom, row: inRow } = await edges();
        if (inRow) expect(focused).toBeGreaterThanOrEqual(bottom);
      }
      await undo.click();
      await expect(
        page.locator('main .MuiAlert-root').filter({ hasText: t('app.gantt.plan.undone') }),
      ).toBeInViewport();
      await expect.poll(async () => (await plan.read()).tasks.some((task) => task.parked)).toBe(false);

      // The same person changes something in another window: an undo would take that back, so none is offered here.
      await more('Step 50').click();
      await page.getByRole('menuitem', { name: t('app.gantt.menu.park'), exact: true }).click();
      await expect(undo).toBeVisible();
      const pour = (await plan.read()).tasks.find(({ id }) => id === plan.ids.Pour);
      await plan.change([{ op: 'task.change', id: plan.ids.Pour, version: pour?.version, name: 'Pour slowly' }]);
      await expect(undo).toHaveCount(0);
      await expect(said).toBeInViewport();
    });
  });
}

test.describe('with a mouse and a keyboard', () => {
  test.use(RUNS[0].use);
  const t = textsOf('en');

  test('the menu works with the keyboard alone, and for all chosen rows', async ({ page }, info) => {
    test.setTimeout(120_000);
    await signIn(page, PEOPLE.alice, t);
    const plan = await planned(await asPerson(page), `Keys ${tagOf('en', info)}`, 'en');
    const parked = async () => (await plan.read()).tasks.filter((task) => task.parked).map(({ name }) => name);
    const entry = (name: string) => page.getByRole('menuitem', { name, exact: true });
    await page.goto(`${plan.address}&view=chart`);

    await cell(page, plan.ids.Paint).click();
    await page.keyboard.press('Shift+F10');
    await expect(entry('Edit')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(cell(page, plan.ids.Paint)).toBeFocused();
    await page.keyboard.press('Shift+F10');
    await page.keyboard.type('par'); // its first letters find it: "Paste below…" has a P too
    await expect(entry('Park')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(parked).toEqual(['Paint']);
    await expect(cell(page, plan.ids.Paint)).toBeFocused();
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(parked).toEqual([]);
    await expect(cell(page, plan.ids.Paint)).toBeFocused();

    // A new one right below, which has the focus when it is there.
    await page.keyboard.press('Shift+F10');
    await page.keyboard.press('ArrowDown');
    await expect(entry('Add task below')).toBeFocused();
    await page.keyboard.press('Enter');
    await page.getByRole('dialog').getByLabel('Name').fill('Clean');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeHidden();
    const clean = (await plan.read()).tasks.find(({ name }) => name === 'Clean')?.id ?? '';
    await expect(bar(page, clean)).toBeFocused();

    await cell(page, plan.ids.Dig).click();
    await cell(page, plan.ids.Paint).click({ modifiers: ['ControlOrMeta'] });
    await cell(page, plan.ids.Dig).click({ button: 'right' });
    await entry('Park 2 tasks').click();
    await expect.poll(parked).toEqual(['Dig', 'Paint']);
    await cell(page, clean).click({ button: 'right' });
    await expect(entry('Park')).toBeVisible();

    // The right button beside the open menu is meant for the row there, which is chosen then.
    const pour = await cell(page, plan.ids.Pour).boundingBox();
    if (!pour) throw new Error('not drawn');
    await page.mouse.click(pour.x + 20, pour.y + pour.height / 2, { button: 'right' });
    await expect(page.getByRole('menu', { name: 'More for Pour' })).toBeVisible();
    await expect(page.getByRole('menu')).toHaveCount(1);
    const chosen = page.locator('os-gantt .b-grid-sub-grid-locked .b-grid-row.b-selected');
    await expect(chosen).toHaveCount(1);
    await expect(chosen).toHaveAttribute('data-id', plan.ids.Pour);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await cell(page, clean).click({ button: 'right' });
    await entry('Delete').click();
    await expect(page.getByText('“Clean” deleted.').first()).toBeVisible();
    await page.getByRole('button', { name: '2 tasks parked' }).click();
    await expect(page.getByRole('button', { name: 'Filter (1)' })).toBeFocused();
    await expect(cell(page, plan.ids.Dig)).toBeVisible();
    await expect(cell(page, plan.ids.Pour)).toHaveCount(0);
  });
});
