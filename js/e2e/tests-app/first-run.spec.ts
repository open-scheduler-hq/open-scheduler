/**
 * The first run with a product (M10 spec §8.1; §12 "setup → wizard → import people"), once for each product, in
 * English on a desktop and in German on a phone. A new organization without a time zone opens on its start page: the
 * admin enters the company (Germany, Bavaria, Berlin's zone, the run's language), finds the products as "Add" buttons
 * (the e2e plugin's too), adds one through its wizard there, goes on to People, imports a CSV file of people (each
 * manager by their email; the teams the lists lack are added from the check), comes back to the start page's People
 * step and is done: the product's home opens, with the checklist and no product switcher (§1.4 item 1). Leave's import
 * has each manager set; in a Planning organization the people imported are on the Schedule by team (§1.4 item 2).
 */
import type { Page } from '@playwright/test';
import { type Api, PEOPLE, signedIn } from './api';
import { choose, expectChosen } from './controls';
import { expect, test } from './fixtures';
import { csvFile, productSwitcher, RUNS, said, type T, tagOf } from './products';
import { personMenu, signIn } from './session';
import { type Language, textsOf } from './texts';
import { treeRows } from './timeline';

const ZONE = 'Europe/Berlin';

/** The server's texts the run reads: the products' names and home pages, and the import's plural. */
const WORDS = {
  en: {
    names: { leave: 'Leave', equipment: 'Equipment & rooms', planning: 'Resource planning' },
    homes: { leave: 'My leave', equipment: 'Find & book', planning: 'Schedule' },
    plugin: 'Desks',
    teamsLabel: 'Teams',
    imported: (count: number) => `Imported ${count} people.`,
  },
  de: {
    names: { leave: 'Urlaub', equipment: 'Geräte & Räume', planning: 'Ressourcenplanung' },
    homes: { leave: 'Mein Urlaub', equipment: 'Suchen & buchen', planning: 'Einsatzplan' },
    plugin: 'Tische',
    teamsLabel: 'Teams',
    imported: (count: number) => `${count} Personen importiert.`,
  },
} as const;

type Kind = keyof (typeof WORDS)['en']['names'];

/** Each product's address (its base) and the people its file brings, by team: the managers are the first of each. */
const CASES: Record<Kind, { base: string; teams: Record<Language, string[]>; people: string[][] }> = {
  leave: {
    base: 'leave',
    teams: { en: ['Support', 'Sales'], de: ['Support', 'Vertrieb'] },
    people: [
      ['Jonas Weber', 'Lea Hoffmann', 'Tim Schulz'],
      ['Sofia Wagner', 'Paul Becker'],
    ],
  },
  equipment: {
    base: 'equipment',
    teams: { en: ['Lab'], de: ['Labor'] },
    people: [['Mara Klein', 'Nico Braun', 'Ida Wolf']],
  },
  planning: {
    base: 'planning',
    teams: { en: ['Engineering', 'Design'], de: ['Entwicklung', 'Gestaltung'] },
    people: [
      ['Ada Lang', 'Ben Roth', 'Cleo Hahn'],
      ['Dora Fuchs', 'Emil Vogel'],
    ],
  },
};

const emailOf = (name: string, tag: string) => `${name.toLowerCase().replace(/\s+/g, '.')}.${tag}@x.example`;

/** The file: Name, E-Mail, Team and Manager (the team's first person, by email), with `;` as Excel writes it. */
function peopleFile(kind: Kind, language: Language, tag: string): string[] {
  const { teams, people } = CASES[kind];
  const lines = ['Name;E-Mail;Team;Manager'];
  people.forEach((members, index) => {
    const team = teams[language][index] ?? '';
    const [manager = ''] = members;
    for (const name of members) {
      lines.push(`${name};${emailOf(name, tag)};${team};${name === manager ? '' : emailOf(manager, tag)}`);
    }
  });
  return lines;
}

/** Nothing of the page is wider than the narrowest phone, 320 px: the three steps' names beside each other were. */
async function fitsNarrowest(page: Page): Promise<void> {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  if (size) await page.setViewportSize(size);
}

/** People's import from its first step: the file, its columns as guessed, the check, the missing teams, the import. */
async function importPeople(page: Page, t: T, kind: Kind, language: Language, tag: string): Promise<void> {
  const lines = peopleFile(kind, language, tag);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.people.import.title'));
  await page.getByLabel(t('app.people.import.file')).setInputFiles(csvFile(lines));
  await expectChosen(page.getByRole('combobox', { name: 'E-Mail' }), { value: 'field.email' });
  await expectChosen(page.getByRole('combobox', { name: 'Manager' }), { value: 'field.manager' });
  await page.getByRole('button', { name: t('app.people.import.check'), exact: true }).click();
  const addTeams = page.getByRole('button', { name: t('app.people.import.addOptions'), exact: true });
  const rows = page.getByRole('table', { name: t('app.people.import.rows') });
  const created = rows.getByText(t('app.people.import.outcome.create'), { exact: true });
  // Leave's and Equipment's teams aren't in the lists yet; Planning's wizard made its own.
  await expect(addTeams.or(created.first())).toBeVisible();
  if (kind !== 'planning') {
    await expect(page.getByText(t('app.people.import.missing').split('{')[0] ?? '')).toBeVisible();
    await addTeams.click();
  }
  await expect(created).toHaveCount(lines.length - 1);
  await page.getByRole('button', { name: t('app.people.import.apply'), exact: true }).click();
  await expect(said(page, WORDS[language].imported(lines.length - 1))).toBeVisible();
}

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);

    for (const kind of ['leave', 'equipment', 'planning'] as const) {
      test(`First run with ${kind}: the company, the product's wizard, People's import, the product's home`, async ({
        page,
      }, info) => {
        // The desktop's run is Chromium's; WebKit runs the phone (mobile-safari).
        test.skip(run.language === 'en' && info.project.name !== 'chromium', 'the desktop runs in Chromium');
        test.slow();
        const language: Language = run.language;
        const t = textsOf(language);
        const words = WORDS[language];
        const name = words.names[kind];
        const tag = `${kind}-${tagOf(language, info)}`;
        const alice: Api = await signedIn(PEOPLE.alice);
        // A new organization: no time zone yet, so its start page begins with the company.
        const { id: organization } = await alice.app<{ id: string }>('POST', '/organizations', {
          name: `First run ${tag}`,
        });
        const base = `/o/${organization}`;
        const step = page.getByRole('main').getByRole('heading', { level: 2 }).first();

        await signIn(page, PEOPLE.alice, t);
        await page.goto(`${base}/start`);
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.start.title'));
        await expect(step).toHaveText(t('app.start.step.company'));
        await fitsNarrowest(page);
        await choose(page.getByLabel(t('app.start.country'), { exact: true }), { value: 'DE' });
        await choose(page.getByLabel(t('app.start.region'), { exact: true }), { value: 'BY' });
        await choose(page.getByLabel(t('app.start.timeZone'), { exact: true }), { value: ZONE });
        await choose(page.getByLabel(t('app.start.language'), { exact: true }), { value: language });
        await page.getByRole('button', { name: t('app.start.continue'), exact: true }).click();

        // The products: each one an "Add" button; this one is added through its wizard.
        await expect(step).toHaveText(t('app.start.step.products'));
        await fitsNarrowest(page);
        const card = (named: string) =>
          page
            .getByRole('main')
            .getByRole('listitem')
            .filter({ has: page.getByRole('heading', { level: 3, name: named, exact: true }) });
        // The built-in ones and the e2e plugin's (tests/e2e_products.py; §1.4 item 11).
        for (const each of [...Object.values(words.names), words.plugin]) {
          await expect(card(each).getByRole('button', { name: t('app.products.add'), exact: true })).toBeVisible();
        }
        const ours = card(name);
        await ours.getByRole('button', { name: t('app.products.add'), exact: true }).click();
        const wizard = page.getByRole('dialog').getByRole('form', { name });
        await expect(wizard.getByRole('button', { name: t('app.products.add'), exact: true })).toBeVisible();
        if (kind === 'planning') {
          await wizard.getByLabel(words.teamsLabel, { exact: true }).fill(CASES.planning.teams[language].join('\n'));
        }
        await wizard.getByRole('button', { name: t('app.products.add'), exact: true }).click();
        await expect(ours.getByText(t('app.start.added'), { exact: true })).toBeVisible({ timeout: 30_000 });
        await page.getByRole('button', { name: t('app.start.continue'), exact: true }).click();

        // People: a list imported from a file.
        await expect(step).toHaveText(t('app.start.step.people'));
        await expect(page.getByText(t('app.start.peopleReadyText'))).toBeVisible();
        await page.getByRole('link', { name: t('app.start.importPeople'), exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`${base}/people/import`));
        await importPeople(page, t, kind, language, tag);
        await expect(page.getByRole('alert')).toHaveCount(0);

        // Back on the start page's People step (its address resumes there): done, the product's home opens.
        await page.goto(`${base}/start?step=people`);
        await expect(step).toHaveText(t('app.start.step.people'));
        await page.getByRole('button', { name: t('app.start.finish'), exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`${base}/${CASES[kind].base}$`), { timeout: 30_000 });
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(words.homes[kind]);
        const checklist = page.getByRole('region', { name: t('app.checklist.title'), exact: true });
        await expect(checklist).toBeVisible();
        await expect(checklist.getByRole('link', { name: t('app.checklist.invite'), exact: true })).toBeVisible();
        await expect(page.getByRole('alert')).toHaveCount(0);

        const library = <R>(method: string, path: string) => alice.library<R>(method, path, undefined, organization);
        const people = (
          await library<{ items: { id: string; name: string; fields: Record<string, unknown> }[] }>(
            'GET',
            '/plugins/products/people?limit=100',
          )
        ).items;
        expect(people.map((person) => person.name).sort()).toEqual(CASES[kind].people.flat().sort());
        if (kind === 'leave') {
          // Each manager, given by email, is the person.
          const idOf = (who: string) => people.find((person) => person.name === who)?.id;
          const managerOf = (who: string) => people.find((person) => person.name === who)?.fields.manager ?? null;
          expect(managerOf('Lea Hoffmann')).toBe(idOf('Jonas Weber'));
          expect(managerOf('Paul Becker')).toBe(idOf('Sofia Wagner'));
          expect(managerOf('Jonas Weber')).toBeNull();
        }
        if (kind === 'planning') {
          // The people imported are on the Schedule, by team, after the open roles.
          const [first = '', second = ''] = CASES.planning.teams[language];
          const [firstPeople = [], secondPeople = []] = CASES.planning.people;
          await expect(treeRows(page)).toHaveText(
            [t('app.planning.shared.openRoles'), first, ...firstPeople, second, ...secondPeople],
            { timeout: 30_000 },
          );
          // The Schedule keeps its "Utilization" button (Leave's Team calendar has none: leave-hr.spec.ts); on a
          // phone it sits in the toolbar's folded part.
          await expect(page.locator('os-timeline button[name="utilization"]')).toHaveJSProperty('hidden', false);
          if (language === 'en') {
            await expect(page.getByRole('button', { name: t('ui.utilization.button'), exact: true })).toBeVisible();
          }
        }
        // One product: no product switcher in the header (§1.4 item 1), which has the organization's menu; on a phone
        // the product's name, and the organizations in the person's menu.
        const header = page.getByRole('banner');
        await expect(productSwitcher(header, t)).toHaveCount(0);
        if (language === 'de') await expect(header.getByText(name, { exact: true })).toBeVisible();
        const called = t('app.shell.switchOrganization', { organization: `First run ${tag}` });
        const switcher = header.getByRole('button', { name: called, exact: true });
        if (language === 'en') await switcher.click();
        else await expect(switcher).toHaveCount(0);
        const menu = language === 'en' ? page.getByRole('menu', { name: called }) : await personMenu(page, 'Alice');
        await expect(menu.locator('[aria-current="true"]')).toHaveAttribute('href', `/o/${organization}`);
        await alice.request.dispose();
      });
    }
  });
}
