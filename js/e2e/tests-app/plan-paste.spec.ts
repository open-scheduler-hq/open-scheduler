/**
 * Copy and paste in Gantt plans (M12 spec §5.1), through the browser's own clipboard: ten rows as Excel gives them in
 * German are read, shown with the cell that is wrong, added and taken back at once; a group is copied into another plan
 * with its links, which only our own type in the clipboard can carry, so in every browser that keeps one; and five
 * numbers go into a column. On a desktop with the keys, in English; on a phone through the menu's field, in German.
 */
import type { Page } from '@playwright/test';
import { type Api, asPerson, PEOPLE } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, said } from './products';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

const PLANS = '/plugins/products/gantt/plans';

/** Excel ends its lines with CR LF, the last one too, and has the cells' look beside them as HTML. */
const rowsOf = (...rows: string[][]) => rows.map((cells) => `${cells.join('\t')}\r\n`).join('');
const HOUSE = rowsOf(
  ['Vorgang', 'Anfang', 'Ende', '% Abgeschlossen', 'Kosten'],
  ['Rohbau', '01.03.2027', '26.03.2027', '35 %', ''],
  ['   Keller', '01.03.2027', '05.03.2027', '100 %', '12.500,50'],
  ['   Wände', '08.03.2027', '19.03.2027', '20 %', '30.000'],
  ['   Decke', '22.03.2027', '26.03.2027', '0 %', '8.000'],
  ['Dach', '29.03.2027', '', '0 %', ''],
  ['   Dachstuhl', '29.03.2027', '02.04.2027', '0 %', 'offen'],
  ['   Ziegel', '05.04.2027', '09.04.2027', '0 %', '9.750,25'],
  ['Fenster', '12.04.2027', '16.04.2027', '0 %', '7.000'],
  ['Estrich', '19.04.2027', '23.04.2027', '0 %', '4.200'],
  ['Abnahme', '30.04.2027', '30.04.2027', '0 %', ''],
);

interface Plan {
  /** Where it runs from. */
  anchor: string;
  tasks: {
    id: string;
    name: string;
    parent_id: string | null;
    start: string | null;
    end: string | null;
    fields: Record<string, unknown>;
    note: string;
    progress: number;
  }[];
  links: { source_id: string; target_id: string; type: string; lag: number }[];
}

/** An organization of Alice's with two plans: one with a field "Kosten" and three tasks, and an empty one. */
async function planned(alice: Api, name: string, language: Language) {
  const organization = await germanOrganization(alice, name, language, 'Europe/Berlin');
  await alice.app('POST', '/products/products.gantt', { answers: {} }, organization);
  const library = <Answer>(method: string, path: string, body?: unknown) =>
    alice.library<Answer>(method, `${PLANS}${path}`, body, organization);
  const make = async (title: string) => {
    const made = await library<{ id: string; revision: number }>('POST', '', { name: title, access: 'open' });
    return {
      ...made,
      address: `/o/${organization}/gantt?plan=${made.id}`,
      read: () => library<Plan>('GET', `/${made.id}`),
      change: (operations: unknown[]) =>
        library('POST', `/${made.id}/changes`, { id: crypto.randomUUID(), operations }),
    };
  };
  const [house, other] = [await make('House'), await make('Other')];
  const fields = [{ key: 'kosten', label: 'Kosten', type: 'number' }];
  await library('PATCH', `/${house.id}/settings`, { fields, revision: house.revision });
  const [group, first, second] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const operations = [
    { op: 'task.add', id: group, name: 'Garden' },
    { op: 'task.add', id: first, parent_id: group, name: 'Path', duration: 2 },
    { op: 'task.add', id: second, parent_id: group, name: 'Pond', duration: 3 },
    { op: 'task.change', id: first, version: 1, note: 'Gravel' },
    { op: 'link.add', id: crypto.randomUUID(), source_id: first, target_id: second, type: 'fs', lag: 1 },
  ];
  await library('POST', `/${house.id}/changes`, { id: crypto.randomUUID(), operations });
  return { house, other };
}

/** Copies `text` as another program does, in a page of its own, with what it looks like there as HTML. */
async function copyElsewhere(page: Page, text: string): Promise<void> {
  const elsewhere = await page.context().newPage();
  await elsewhere.setContent('<p id="marked">copied</p>');
  await elsewhere.evaluate((plain) => {
    document.addEventListener('copy', (event) => {
      event.clipboardData?.setData('text/plain', plain);
      event.clipboardData?.setData('text/html', '<table><tr><td>Never read</td></tr></table>');
      event.preventDefault();
    });
    getSelection()?.selectAllChildren(document.getElementById('marked') as HTMLElement);
  }, text);
  await elsewhere.keyboard.press('ControlOrMeta+c');
  await elsewhere.close();
  await page.bringToFront();
}

/**
 * Whether the browser gives a page back what one copied under a type of its own. Every browser with a window does.
 * Firefox without one keeps only text, HTML and pictures (its `HeadlessClipboard`), which doesn't show on a Mac: there
 * it reads what it copied itself from a store in front of that.
 */
async function keepsOwnTypes(page: Page): Promise<boolean> {
  const plain = await page.context().newPage();
  await plain.setContent('<p id="marked">copied</p>');
  await plain.evaluate(() => {
    document.addEventListener('copy', (event) => {
      event.clipboardData?.setData('text/plain', 'text');
      event.clipboardData?.setData('application/vnd.example+json', 'own');
      event.preventDefault();
    });
    document.addEventListener('paste', (event) => {
      const [text, own] = ['text/plain', 'application/vnd.example+json'].map((type) =>
        event.clipboardData?.getData(type),
      );
      document.title = `${text}, ${own || 'nothing'}`;
    });
    getSelection()?.selectAllChildren(document.getElementById('marked') as HTMLElement);
  });
  await plain.keyboard.press('ControlOrMeta+c');
  await plain.keyboard.press('ControlOrMeta+v');
  await expect(plain).toHaveTitle(/^text, /);
  const title = await plain.title();
  await plain.close();
  await page.bringToFront();
  return title === 'text, own';
}

const cell = (page: Page, name: string, column: string) =>
  page
    .locator('os-gantt .b-grid-sub-grid-locked .b-grid-row')
    .filter({ hasText: name })
    .locator(`[data-column="osg-${column}"]`);

/** To the cell with a task's cost, which the table has to scroll to: with the arrows, past the status. */
async function toCost(page: Page, name: string): Promise<void> {
  await cell(page, name, 'progress').click();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await onCost(page);
}

/** Until the focus is on a cell with a cost. */
async function onCost(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => document.querySelector('os-gantt')?.shadowRoot?.activeElement?.getAttribute('data-column')),
    )
    .toBe('osg-field:kosten');
}

/** The names in the chart's table, from the top down. */
const names = (page: Page) =>
  page.locator('os-gantt .b-grid-sub-grid-locked .b-grid-row').evaluateAll((all) =>
    all
      .filter((row) => !row.querySelector('.osg-add'))
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
      .map((row) => row.querySelector('[data-column="osg-name"]')?.textContent?.trim()),
  );

test.describe('with the keys', () => {
  test.skip(({ isMobile }) => isMobile, 'a desktop has keys');
  test.use({ viewport: { width: 1400, height: 900 }, locale: 'en-US' });

  test('ten rows from Excel, a group into another plan, and five numbers into a column', async ({
    page,
    browserName,
  }, info) => {
    test.setTimeout(180_000);
    const t = textsOf('en');
    await signIn(page, PEOPLE.alice, t);
    const alice = await asPerson(page);
    const { house, other } = await planned(alice, `Paste ${info.project.name}${info.retry}`, 'en');
    await page.goto(house.address);
    await expect(cell(page, 'Pond', 'name')).toBeVisible();
    const dialog = page.getByRole('dialog', { name: 'Paste tasks' });

    // Ten rows, after the row that is chosen. Nothing is saved before the reader has seen them.
    await copyElsewhere(page, HOUSE);
    await cell(page, 'Garden', 'number').click();
    await page.keyboard.press('ControlOrMeta+v');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('10 tasks, 2 groups among them.')).toBeVisible();
    await expect(dialog.getByRole('table', { name: 'What is added' }).getByRole('row')).toHaveCount(11);
    const wrong = dialog.getByRole('table', { name: 'What can’t be taken over' }).getByRole('row');
    await expect(wrong).toHaveCount(2);
    await expect(wrong.last()).toContainText('offen');
    await expect(wrong.last()).toContainText('Not a number');
    await expect(dialog.getByRole('combobox', { name: 'Where' })).toContainText('After “Garden”');
    expect((await house.read()).tasks).toHaveLength(3);
    await dialog.getByRole('button', { name: 'Add 10 tasks' }).click();
    await expect(dialog).toBeHidden();
    const added = said(page, 'Added 10 tasks.');
    await expect(added).toBeVisible();
    const { tasks } = await house.read();
    const inside = (name: string) => tasks.find((task) => task.name === name);
    expect(inside('Wände')).toMatchObject({
      start: '2027-03-08',
      end: '2027-03-20',
      progress: 20,
      fields: { kosten: 30000 },
    });
    expect(inside('Keller')).toMatchObject({ parent_id: inside('Rohbau')?.id, fields: { kosten: 12500.5 } });
    expect(inside('Dachstuhl')?.fields).toEqual({});
    await expect.poll(() => names(page)).toEqual(expect.arrayContaining(['Garden', 'Pond', 'Rohbau', 'Abnahme']));
    // The first new one has the focus, so the next key goes on from there.
    await expect
      .poll(() =>
        page.evaluate(() =>
          document
            .querySelector('os-gantt')
            ?.shadowRoot?.activeElement?.closest('[data-task-id]')
            ?.getAttribute('data-task-id'),
        ),
      )
      .toBe(inside('Rohbau')?.id);

    await page
      .getByRole('status')
      .filter({ has: page.getByText('Added 10 tasks.') })
      .waitFor();
    await page
      .locator('.MuiAlert-root')
      .filter({ hasText: 'Added 10 tasks.' })
      .getByRole('button', { name: 'Undo' })
      .click();
    await expect.poll(async () => (await house.read()).tasks.length).toBe(3);

    // A group with its links and notes, into a plan that has no such field.
    const keeps = await keepsOwnTypes(page);
    await cell(page, 'Garden', 'name').click();
    await page.keyboard.press('ControlOrMeta+c');
    await expect(said(page, 'Copied 3 tasks.')).toBeVisible();
    await page.goto(other.address);
    await expect(page.getByRole('heading', { level: 1, name: 'Other' })).toBeVisible();
    await expect(page.locator('os-gantt')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+v');
    await dialog.getByRole('button', { name: 'Add 3 tasks' }).click();
    await expect(said(page, 'Added 3 tasks.')).toBeVisible();
    const there = await other.read();
    const id = (name: string) => there.tasks.find((task) => task.name === name)?.id;
    const path = there.tasks.find((task) => task.name === 'Path');
    expect(path?.parent_id).toBe(id('Garden'));
    if (keeps) {
      expect(there.links).toMatchObject([{ source_id: id('Path'), target_id: id('Pond'), type: 'fs', lag: 1 }]);
      expect(path?.note).toBe('Gravel');
    } else {
      // The text alone has the tasks and their levels.
      expect(`${browserName} on ${process.platform}`).toBe('firefox on linux');
      expect(there.links).toEqual([]);
    }

    // Five numbers from a column: the two rows below take theirs, and the rest is said.
    await page.goto(house.address);
    await copyElsewhere(page, '1.200,50\r\n800\r\nviel\r\n4\r\n5\r\n');
    await toCost(page, 'Path');
    await page.keyboard.press('ControlOrMeta+v');
    await expect(dialog.getByRole('radio', { name: 'Write into the cells from “Path”, “Kosten”' })).toBeChecked();
    await expect(dialog.getByText('2 cells change.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Write 2 cells' }).click();
    await expect(said(page, 'Wrote 2 cells.')).toBeVisible();
    await onCost(page);
    const costs = (await house.read()).tasks.map(({ name, fields }) => [name, fields.kosten]);
    expect(costs).toEqual([
      ['Garden', undefined],
      ['Path', 1200.5],
      ['Pond', 800],
    ]);

    // One cell into another: no dialog for that.
    await toCost(page, 'Path');
    await page.keyboard.press('ControlOrMeta+c');
    await expect(said(page, 'Copied “1200.5”.')).toBeVisible();
    await toCost(page, 'Pond');
    await page.keyboard.press('ControlOrMeta+v');
    await expect(said(page, '“Pond”, “Kosten”: 1,200.5.')).toBeVisible();
    await expect(dialog).toBeHidden();

    // A running project, from before the plan starts: said before, said after, and its dates hold once the plan allows.
    await page.goto(other.address);
    await expect(cell(page, 'Pond', 'name')).toBeVisible();
    await copyElsewhere(
      page,
      rowsOf(['Task', 'Start', 'End'], ['Survey', '2026-11-03', '2026-11-05'], ['Permit', '2026-11-06', '2026-11-20']),
    );
    await cell(page, 'Pond', 'number').click();
    await page.keyboard.press('ControlOrMeta+v');
    await expect(
      dialog.getByText(/^2 tasks are dated before the plan starts on .*: they will stand there\.$/),
    ).toBeVisible();
    await expect(dialog.getByText(/^To have them at their own dates, set an earlier start for the plan/)).toBeVisible();
    await expect(dialog.getByText('Nov 3, 2026 → ')).toBeVisible();
    await dialog.getByRole('button', { name: 'Add 2 tasks' }).click();
    const held = /Added 2 tasks\. “Survey” can’t be there: .* 1 more task isn’t at the given date either\./;
    await expect(page.getByRole('status').filter({ hasText: held })).toBeVisible();
    const starts = async () => {
      const { anchor, tasks } = await other.read();
      return ['Survey', 'Permit'].map((name) => {
        const start = tasks.find((task) => task.name === name)?.start;
        return start === anchor ? 'the plan’s' : start;
      });
    };
    expect(await starts()).toEqual(['the plan’s', 'the plan’s']);
    await other.change([{ op: 'plan.change', start: '2026-11-01' }]);
    expect(await starts()).toEqual(['2026-11-03', '2026-11-06']);
  });
});

test.describe('on a phone', () => {
  test.skip(({ isMobile }) => !isMobile, 'a phone has no such keys');
  test.use({ locale: 'de-DE' });

  test('the menu opens a field to paste into, which reads what is in it at once', async ({ page }, info) => {
    test.setTimeout(120_000);
    const t = textsOf('de');
    await signIn(page, PEOPLE.alice, t);
    const alice = await asPerson(page);
    const { house } = await planned(alice, `Einfügen ${info.project.name}${info.retry}`, 'de');
    await copyElsewhere(page, HOUSE);
    await page.goto(house.address);
    await page.getByRole('button', { name: t('app.gantt.plan.moreFor', { name: 'House' }) }).click();
    await page.getByRole('menuitem', { name: 'Aufgaben einfügen …' }).click();
    const dialog = page.getByRole('dialog', { name: 'Aufgaben einfügen' });
    await expect(dialog.getByText(/^Kopieren Sie Zeilen in Excel/)).toBeVisible();
    const field = dialog.getByRole('textbox', { name: 'Kopierte Zeilen' });
    await field.focus();
    await page.keyboard.press('ControlOrMeta+v');
    await expect(dialog.getByText('10 Aufgaben, darunter 2 Gruppen.')).toBeVisible();
    await dialog.getByRole('button', { name: '10 Aufgaben hinzufügen' }).click();
    await expect(said(page, '10 Aufgaben hinzugefügt.')).toBeVisible();
    await expect(page.locator('tr[data-row]')).toHaveCount(13);
    await page
      .locator('.MuiAlert-root')
      .filter({ hasText: 'hinzugefügt' })
      .getByRole('button', { name: 'Rückgängig' })
      .click();
    await expect(page.locator('tr[data-row]')).toHaveCount(3);
  });
});
