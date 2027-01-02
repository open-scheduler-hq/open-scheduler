/**
 * What stands on the app's pages has room in German, whose words are longer: beside the navigation on a small laptop,
 * at 1024 px, and at 900, the narrowest window that shows the navigation beside the page; and on a phone.
 */
import type { Page } from '@playwright/test';
import { type Api, PEOPLE, signedIn } from './api';
import { expect, test } from './fixtures';
import { measured } from './look';
import { germanOrganization } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('de');
test.use({ locale: 'de-DE', viewport: { width: 1024, height: 768 } });

/** Leave and Equipment & rooms in an organization of Alice's, with people of a team, one of whom joined in the year. */
async function organization(alice: Api, name: string): Promise<string> {
  const org = await germanOrganization(alice, name, 'de', 'Europe/Berlin');
  await alice.app('POST', '/products/products.leave', { answers: {} }, org);
  await alice.app('POST', '/products/products.equipment', { answers: {} }, org);
  const library = <R>(method: string, path: string, body?: unknown) => alice.library<R>(method, path, body, org);
  const { items } = await library<{
    items: { id: string; field_defs: { key: string; options: unknown[] | null }[] }[];
  }>('GET', '/resource-types?external_id=products.person');
  const type = items[0];
  if (!type) throw new Error('People has no person type');
  await library('PATCH', `/resource-types/${type.id}`, {
    field_defs: type.field_defs.map((def) =>
      def.key === 'team' ? { ...def, options: [{ value: 'dev', label: 'Entwicklung' }] } : def,
    ),
  });
  const year = new Date().getFullYear();
  for (const [who, joined] of [
    ['Anna Schmidt', '2020-01-01'],
    ['Konstantin Schneider', `${year}-07-01`],
  ])
    await library('POST', '/plugins/products/people', { name: who, fields: { team: 'dev', joined } });
  return org;
}

/** The parts of the box called `name` that stand beyond its edges, with how far. */
const outside = (page: Page, name: string) =>
  page.getByRole('search', { name }).evaluate((box) => {
    const edge = box.getBoundingClientRect();
    return [...box.querySelectorAll('*')].flatMap((part) => {
      const { left, right, width } = part.getBoundingClientRect();
      const by = Math.round(Math.max(right - edge.right, edge.left - left));
      return width > 1 && by > 0 ? [`${part.tagName} ${part.textContent}: ${by} px`] : [];
    });
  });

/** The fields of the box called `name` whose value is wider than the room for it. */
const cut = (page: Page, name: string) =>
  page
    .getByRole('search', { name })
    .evaluate((box) =>
      [...box.querySelectorAll('input, [role="group"], [role="combobox"]')]
        .filter((field) => field.clientWidth > 1 && field.scrollWidth > field.clientWidth + 1)
        .map((field) => `${field.getAttribute('aria-label') ?? field.id}: ${field.scrollWidth}/${field.clientWidth}`),
    );

test('Leave’s report and the search for equipment fit beside the navigation', async ({ page }, info) => {
  const alice = await signedIn(PEOPLE.alice);
  const org = await organization(alice, `Laptop ${info.project.name}${info.retry}`);
  await measured(page);
  await signIn(page, PEOPLE.alice, t);

  await page.goto(`/o/${org}/leave/reports`);
  const report = page.getByRole('table', { name: t('app.leave.reports.caption') });
  await expect(report.getByRole('row')).toHaveCount(3);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => window.__osLook.squeezed())).toEqual([]);

  const search = t('app.equipment.find.search');
  const found: Record<string, string[]> = {};
  for (const width of [1024, 900]) {
    await page.setViewportSize({ width, height: 768 });
    await page.goto(`/o/${org}/equipment`);
    await expect(page.getByRole('search', { name: search }).getByLabel(t('app.equipment.find.amount'))).toBeVisible();
    found[width] = [...(await outside(page, search)), ...(await cut(page, search))];
  }
  expect(found).toEqual({ 900: [], 1024: [] });
  await alice.request.dispose();
});

test('a row’s buttons stand beside its name in the administration, and a workspace’s tabs take two rows', async ({
  page,
}, info) => {
  const alice = await signedIn(PEOPLE.alice);
  const org = await organization(alice, `Laptop rows ${info.project.name}${info.retry}`);
  const long = 'Außenstelle Nürnberg-Langwasser mit Bereitschaftsdienst am Wochenende und an Feiertagen';
  await alice.library('POST', '/calendars', { name: long, time_zone: 'Europe/Berlin' }, org);
  const { items } = await alice.library<{ items: { id: string; name: string }[] }>(
    'GET',
    '/workspaces',
    undefined,
    org,
  );
  await measured(page);
  await signIn(page, PEOPLE.alice, t);

  await page.goto(`/o/${org}/admin/advanced/calendars`);
  const main = page.getByRole('main');
  await expect(main.getByRole('link', { name: long })).toBeVisible();
  const rows = await main.locator('tbody tr').evaluateAll((all) =>
    all.map((row) => {
      const box = (part: Element | null | undefined) => {
        const { top, bottom, left, right } = part?.getBoundingClientRect() ?? new DOMRect();
        return { top, bottom, left, right };
      };
      const cells = [...row.children];
      return { row: box(row), cells: cells.map(box), buttons: [...row.querySelectorAll('button, td a')].map(box) };
    }),
  );
  expect(rows.length).toBeGreaterThan(3);
  for (const { row, cells, buttons } of rows) {
    const [name, ...rest] = cells;
    const actions = rest.pop();
    if (!name || !actions) throw new Error('no cells');
    expect(Math.abs(actions.top - name.top), 'the buttons’ line is the name’s').toBeLessThan(12);
    expect(actions.left, 'they stand after it').toBeGreaterThanOrEqual(name.right);
    expect(row.right - Math.max(...buttons.map(({ right }) => right)), 'at the end of the row').toBeLessThan(24);
    for (const cell of rest) expect(cell.top, 'the rest stands under both').toBeGreaterThanOrEqual(name.bottom);
  }
  expect(await page.evaluate(() => window.__osLook.squeezed())).toEqual([]);

  await page.goto(`/o/${org}/admin/advanced/workspaces/${items[0]?.id}`);
  const tabs = page.getByRole('navigation', { name: items[0]?.name ?? '', exact: true }).getByRole('listitem');
  await expect(tabs).toHaveCount(8);
  const tops = await tabs.evaluateAll((all) => all.map((tab) => Math.round(tab.getBoundingClientRect().top)));
  expect(new Set(tops).size, 'the rows the tabs take').toBe(2);
  await alice.request.dispose();
});

test('the notifications’ table breaks no short word on a phone', async ({ page }, info) => {
  const alice = await signedIn(PEOPLE.alice);
  const org = await organization(alice, `Phone words ${info.project.name}${info.retry}`);
  await measured(page);
  await signIn(page, PEOPLE.alice, t);
  const found: Record<string, string[]> = {};
  for (const width of [390, 360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/o/${org}/settings/notifications`);
    await expect(page.getByRole('table').getByRole('checkbox').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    found[width] = await page.evaluate(() => window.__osLook.squeezed());
  }
  expect(found).toEqual({ 320: [], 360: [], 390: [] });
  await alice.request.dispose();
});

/** A plan in an organization of Alice's, with long German names, a link, a milestone, a task without a date and a parked one. */
async function ganttPlan(
  alice: Api,
  name: string,
): Promise<{ org: string; plan: string; task: string; group: string }> {
  const org = await germanOrganization(alice, name, 'de', 'Europe/Berlin');
  await alice.app('POST', '/products/products.gantt', { answers: {} }, org);
  const plans = '/plugins/products/gantt/plans';
  const made = await alice.library<{ id: string }>(
    'POST',
    plans,
    { name: 'Neugestaltung der Unternehmenswebsite und Öffentlichkeitsarbeit' },
    org,
  );
  const [group, first, second, parked] = Array.from({ length: 4 }, () => crypto.randomUUID()) as [
    string,
    string,
    string,
    string,
  ];
  // Long over, and a task that is parked: so the lists have to say that as well.
  const missed = '2026-01-15';
  await alice.library(
    'POST',
    `${plans}/${made.id}/changes`,
    {
      id: crypto.randomUUID(),
      operations: [
        { op: 'task.add', id: group, name: 'Konzeption und Anforderungserhebung' },
        { op: 'task.add', id: first, parent_id: group, name: 'Nutzerbefragung durchführen', duration: 4 },
        { op: 'task.add', id: second, parent_id: group, name: 'Seitenstruktur abstimmen', duration: 3 },
        {
          op: 'task.add',
          id: crypto.randomUUID(),
          name: 'Konzeptfreigabe durch die Geschäftsführung',
          milestone: true,
        },
        { op: 'task.add', id: crypto.randomUUID(), name: 'Mitarbeiterfotos', unscheduled: true },
        { op: 'task.add', id: parked, name: 'Barrierefreiheitsprüfung' },
        { op: 'link.add', id: crypto.randomUUID(), source_id: first, target_id: second, type: 'fs', lag: 2 },
        { op: 'task.change', id: second, version: 1, deadline: missed },
        { op: 'task.change', id: parked, version: 1, parked: true },
        {
          op: 'period.add',
          id: crypto.randomUUID(),
          name: 'Internationale Fachmesse für Veranstaltungstechnik',
          color: '#c0392b',
          start: '2027-02-18',
          end: '2027-02-25',
        },
      ],
    },
    org,
  );
  await alice.library(
    'POST',
    `${plans}/${made.id}/template`,
    {
      name: 'Neugestaltung einer Unternehmenswebsite mit Öffentlichkeitsarbeit',
      description: 'So gestalten wir Unternehmenswebsites neu, von der Anforderungserhebung bis zur Freigabe.',
    },
    org,
  );
  return { org, plan: made.id, task: second, group };
}

test('Gantt’s pages and dialogs fit in German, beside the navigation and on a phone', async ({ page }, info) => {
  test.setTimeout(120_000);
  const alice = await signedIn(PEOPLE.alice);
  const { org, plan, task, group } = await ganttPlan(alice, `Gantt ${info.project.name}${info.retry}`);
  await measured(page);
  await signIn(page, PEOPLE.alice, t);
  const menu = async (entry: string) => {
    await page.getByRole('button', { name: /^Mehr zu Neugestaltung der Unternehmenswebsite/ }).click();
    await page.getByRole('menuitem', { name: entry }).click();
  };
  const base = `/o/${org}/gantt`;
  const views: Record<string, () => Promise<unknown>> = {
    plans: () => page.goto(base),
    chart: () => page.goto(`${base}?plan=${plan}&view=chart`),
    list: () => page.goto(`${base}?plan=${plan}&view=list`),
    history: () => page.goto(`${base}?plan=${plan}&view=history`),
    'task dialog': () => page.goto(`${base}?plan=${plan}&view=list&task=${task}`),
    'new plan': () => page.goto(`${base}?plan=new`),
    'plan dialog': async () => {
      await page.goto(`${base}?plan=${plan}`);
      await menu(t('app.gantt.plans.edit'));
    },
    people: async () => {
      await page.goto(`${base}?plan=${plan}`);
      await menu(t('app.gantt.plan.people'));
    },
    'periods dialog': async () => {
      await page.goto(`${base}?plan=${plan}`);
      await menu(t('gantt.periods'));
    },
    'dialog to change a period': async () => {
      await page.goto(`${base}?plan=${plan}`);
      await menu(t('gantt.periods'));
      await page.getByRole('button', { name: /^„Internationale Fachmesse.*“ bearbeiten$/ }).click();
    },
    templates: () => page.goto(`${base}/templates`),
    'template dialog': async () => {
      await page.goto(`${base}/templates`);
      await page.getByRole('button', { name: /^Neugestaltung.* bearbeiten$/ }).click();
    },
    'group dialog': () => page.goto(`${base}?plan=${plan}&view=list&task=${group}`),
    'dialog to duplicate the group': async () => {
      await page.goto(`${base}?plan=${plan}&view=list&task=${group}`);
      await page.getByRole('button', { name: 'Gruppe duplizieren' }).click();
    },
    'dialog to save a template': async () => {
      await page.goto(`${base}?plan=${plan}`);
      await menu(t('app.gantt.template.save'));
    },
    'dialog to copy the plan': async () => {
      await page.goto(`${base}?plan=${plan}`);
      await menu(t('app.gantt.copy.plan'));
    },
    'dialog to paste tasks': async () => {
      await page.goto(`${base}?plan=${plan}`);
      await menu(t('app.gantt.paste.open'));
      const rows = [
        'Vorgang\tAnfang\tEnde\tAnsprechpartner',
        'Genehmigungsplanungsunterlagen\t3/4/2027\tnach Ostern\tAda',
        // From before the plan starts.
        'Bodengutachtenauftragsvergabe\t3/4/2020\t5/4/2020\tBen',
      ];
      await page.getByRole('textbox', { name: t('app.gantt.paste.field') }).fill(rows.join('\n'));
      await page.getByRole('table', { name: t('app.gantt.paste.unread') }).waitFor();
    },
  };
  const found: Record<string, string[]> = {};
  for (const width of [1024, 900, 360]) {
    await page.setViewportSize({ width, height: 768 });
    for (const [view, open] of Object.entries(views)) {
      await open();
      await expect(page.locator('h1').first()).toBeVisible();
      if (view === 'chart') await expect(page.locator('os-gantt .b-gantt-task-wrap').first()).toBeVisible();
      else if (/dialog|plan$|people/.test(view)) await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      const lines = await page.evaluate(() => [
        ...window.__osLook.tooWide(),
        ...window.__osLook.squeezed(),
        ...window.__osLook.twoScrolls(),
        // A button's words, and a column's name in the chart, whole.
        ...[...document.querySelectorAll('button')]
          .filter((button) => button.offsetWidth > 0 && button.scrollWidth > button.clientWidth + 1)
          .map((button) => `the button "${button.textContent}" is cut`),
        ...[...(document.querySelector('os-gantt')?.shadowRoot?.querySelectorAll('.b-grid-header-text-content') ?? [])]
          .filter((head) => head.scrollWidth > head.clientWidth + 1)
          .map((head) => `the column "${head.textContent}" is cut`),
      ]);
      if (lines.length > 0) found[`${view} at ${width}`] = lines;
    }
  }
  expect(found).toEqual({});
  await alice.request.dispose();
});

test('a plan’s own long words keep the buttons of a dialog inside it', async ({ page }, info) => {
  const alice = await signedIn(PEOPLE.alice);
  const { org, plan, task, group } = await ganttPlan(alice, `Words ${info.project.name}${info.retry}`);
  const one = `/plugins/products/gantt/plans/${plan}`;
  const { revision } = await alice.library<{ revision: number }>('GET', one, undefined, org);
  // Thirty letters each.
  const words = { task: 'Genehmigungsplanungsunterlagen', group: 'Ausführungsvorbereitungsarbeit' };
  await alice.library('PATCH', `${one}/settings`, { words, revision }, org);
  await signIn(page, PEOPLE.alice, t);
  const dialog = page.getByRole('dialog');
  const found: Record<string, string[]> = {};
  for (const width of [1280, 600, 360]) {
    await page.setViewportSize({ width, height: 768 });
    for (const [id, word] of [
      [task, words.task],
      [group, words.group],
    ]) {
      await page.goto(`/o/${org}/gantt?plan=${plan}&view=list&task=${id}`);
      await expect(dialog.getByRole('button', { name: `${word} duplizieren`, exact: true })).toBeVisible();
      await expect(dialog.getByRole('button', { name: `${word} löschen`, exact: true })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const wrong = await dialog.evaluate((element) => {
        const edge = element.getBoundingClientRect();
        const buttons = [...element.querySelectorAll<HTMLElement>('.form-actions button')].map((button) => ({
          button,
          box: button.getBoundingClientRect(),
        }));
        return buttons.flatMap(({ button, box }, n) => {
          const by = Math.round(Math.max(edge.left - box.left, box.right - edge.right, box.bottom - edge.bottom));
          const over = buttons
            .slice(n + 1)
            .filter(
              ({ box: other }) =>
                box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom,
            );
          return [
            ...(by > 0 ? [`"${button.textContent}" stands out by ${by} px`] : []),
            ...(button.scrollWidth > button.clientWidth + 1 ? [`"${button.textContent}" is cut`] : []),
            ...over.map((other) => `"${button.textContent}" stands over "${other.button.textContent}"`),
          ];
        });
      });
      if (wrong.length > 0) found[`${word} at ${width}`] = wrong;
    }
  }
  expect(found).toEqual({});
  await alice.request.dispose();
});
