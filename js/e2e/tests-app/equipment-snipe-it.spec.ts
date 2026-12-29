/**
 * Moving over from Snipe-IT (M10 spec §6.3), once in English on a desktop and once in German on a phone: an admin
 * chooses the custom asset report as Snipe-IT writes it (its mark at the start, a cell guarded, a quote after a
 * backslash left single; what is in it is made up) in the Catalogue of an organization whose Equipment has its first
 * categories and one site. Its columns are recognized, what is about people is named and never offered, an archived
 * asset stays out, a new category is made and a location becomes a group of the site. The same file again finds
 * everything as it is, and makes nothing twice.
 */
import type { Page } from '@playwright/test';
import { every, PEOPLE, signedIn } from './api';
import { choose, expectChosen, expectNoWords } from './controls';
import { expect, test } from './fixtures';
import { germanOrganization, tagOf } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const ENGINE = /workspace|resource|arbeitsbereich|ressource|buchungstyp|buchungsart/i;

const HEADER = {
  en: 'ID,Company,Asset Name,Asset Tag,Model,Category,Manufacturer,Serial,Location,Checked Out,Username,Notes,Status,Notes',
  de: 'ID,Firma,Asset Name,Asset Tag,Modell,Kategorie,Hersteller,Seriennummer,Standort,Herausgegeben,Username,Notizen,Status,Notizen',
} as const;

const report = (language: 'en' | 'de') =>
  [
    `\u{feff}${HEADER[language]}`,
    '1,Example Ltd,Laptop 7,A-7,"Slim 14\\" X",Notebooks,Example Computers,SN7,Shelf A,Kim Sample,ksample,has a cat,"Ready (deployed)",Blue sleeve',
    '2,Example Ltd,,A-8,Slim 13,Notebooks,Example Computers,`-SN8,Shelf A,,,,"Ready (deployable)",',
    '3,Example Ltd,Old scope,A-9,Axio,Scopes,Example Optics,SN9,Shelf A,,,,"Broken (archived)",',
    '',
  ].join('\r\n');

/** A message with its placeholders filled; `count` picks "one" or "other". */
function filled(message: string, values: Record<string, string | number>): string {
  const plural = /^\{count, plural, one \{(.*)\} other \{(.*)\}\}$/.exec(message);
  const text = plural ? ((values.count === 1 ? plural[1] : plural[2]) ?? '') : message;
  return text
    .replace(/#/g, String(values.count))
    .replace(/\{(\w+)(?:, number)?\}/g, (all, name: string) => (name in values ? String(values[name]) : all));
}

async function fits(page: Page): Promise<void> {
  const width = page.viewportSize()?.width ?? 0;
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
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

    test('Snipe-IT’s own report fills the catalogue, and the same file again changes nothing', async ({
      page,
    }, info) => {
      test.slow();
      const { language } = run;
      const t = textsOf(language);
      const alice = await signedIn(PEOPLE.alice);
      const organization = await germanOrganization(
        alice,
        `Moving over ${tagOf(language, info)}`,
        language,
        'Europe/Berlin',
      );
      await alice.app('POST', '/products/products.equipment', { answers: {} }, organization);
      const library = <R>(path: string) => alice.library<R>('GET', path, undefined, organization);
      const { workspace_id } = await library<{ workspace_id: string }>('/plugins/products/equipment');
      type Node = { id: string; label: string | null; parent_id: string | null; resource_id: string | null };
      const nodes = () => library<Node[]>(`/workspaces/${workspace_id}/nodes`);
      const site = (await nodes()).find((node) => node.parent_id === null && node.resource_id === null);
      if (!site?.label) throw new Error('Equipment has no site');
      const press = (key: string) => page.getByRole('button', { name: t(key), exact: true }).click();
      const said = (text: string) => page.getByRole('status').filter({ hasText: text });
      const step = (key: string) => page.getByRole('heading', { level: 2, name: t(key), exact: true });
      const file = { name: 'custom-assets-report.csv', mimeType: 'text/csv', buffer: Buffer.from(report(language)) };

      await signIn(page, PEOPLE.alice, t);
      await page.goto(`/o/${organization}/equipment/catalogue`);
      await page.getByRole('link', { name: t('app.equipment.admin.import'), exact: true }).click();
      await page.getByLabel(t('app.equipment.import.file'), { exact: true }).setInputFiles(file);

      await expect(step('app.equipment.import.columnsStep')).toBeFocused();
      await expect(said(t('app.equipment.import.snipeIt'))).toBeVisible();
      const [, , , , , category, , , place, checkedOut, username] = HEADER[language].split(',') as string[];
      await expectChosen(page.getByLabel(category ?? '', { exact: true }), t('app.equipment.csv.category'));
      await expectChosen(page.getByLabel(place ?? '', { exact: true }), t('app.equipment.csv.place'));
      const notes = language === 'en' ? 'Notes' : 'Notizen';
      const people = [checkedOut, username, notes].join(', ');
      await expect(
        page.getByText(filled(t('app.equipment.import.people'), { columns: people }), { exact: true }),
      ).toBeVisible();
      await expect(page.getByLabel(checkedOut ?? '', { exact: true })).toHaveCount(0);
      await expectNoWords(page, ENGINE);
      await fits(page);
      await press('app.equipment.import.next');

      await expect(step('app.equipment.import.sortStep')).toBeFocused();
      await expect(page.getByRole('checkbox', { name: 'Ready (deployable) (1)' })).toBeChecked();
      await expect(page.getByRole('checkbox', { name: 'Broken (archived) (1)' })).not.toBeChecked();
      const newLoans = filled(t('app.equipment.import.newCategory'), {
        kind: t('app.equipment.catalogue.kind.loan'),
      });
      await expectChosen(page.getByLabel('Notebooks (2)', { exact: true }), newLoans);
      await expect(page.getByLabel('Scopes (1)', { exact: true })).toHaveCount(0);
      const inSite = filled(t('app.equipment.import.inSite'), { site: site.label });
      await choose(page.getByLabel(t('app.equipment.import.makePlaces'), { exact: true }), inSite);
      await expectNoWords(page, ENGINE);
      await fits(page);
      await press('app.equipment.import.check');

      await expect(step('app.equipment.import.checkStepLast')).toBeFocused();
      await expect(
        said(filled(t('app.equipment.import.summary'), { create: 2, update: 0, unchanged: 0 })),
      ).toBeVisible();
      await expect(
        page.getByText(filled(t('app.equipment.import.newCategories'), { count: 1, names: 'Notebooks' }), {
          exact: true,
        }),
      ).toBeVisible();
      // The check alone made nothing.
      expect((await nodes()).some((node) => node.label === 'Shelf A')).toBe(false);
      await expectNoWords(page, ENGINE);
      await fits(page);
      await press('app.equipment.import.apply');
      await expect(said(filled(t('app.equipment.import.done'), { added: 2, changed: 0 }))).toBeVisible();
      await expectNoWords(page, ENGINE);

      type Item = { id: string; external_id: string | null; name: string; description: string | null; fields: object };
      const items = async () =>
        (await every<Item>(alice, '/resources?limit=100', organization))
          .filter((item) => item.external_id?.startsWith('A-'))
          .sort((a, b) => a.name.localeCompare(b.name));
      const made = await items();
      const maker = language === 'en' ? 'Manufacturer' : 'Hersteller';
      const model = language === 'en' ? 'Model' : 'Modell';
      expect(made).toMatchObject([
        { external_id: 'A-8', name: 'A-8', fields: { serial_number: '-SN8' } },
        {
          external_id: 'A-7',
          name: 'Laptop 7',
          description: `${model}: Slim 14\\" X\n${maker}: Example Computers\nBlue sleeve`,
          fields: { serial_number: 'SN7' },
        },
      ]);
      const placed = await nodes();
      const shelf = placed.filter((node) => node.label === 'Shelf A');
      expect(shelf.map((node) => node.parent_id)).toEqual([site.id]);
      expect(placed.filter((node) => made.some((item) => item.id === node.resource_id))).toHaveLength(2);

      // The Catalogue shows them, with the category made; the same file once more makes nothing twice.
      await page.getByRole('link', { name: t('app.equipment.import.back'), exact: true }).click();
      const table = page.getByRole('table', { name: t('app.equipment.catalogue.categories'), exact: true });
      await expect(table.getByRole('link', { name: 'Notebooks', exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Laptop 7', exact: true })).toBeVisible();
      await page.getByRole('link', { name: t('app.equipment.admin.import'), exact: true }).click();
      await page.getByLabel(t('app.equipment.import.file'), { exact: true }).setInputFiles(file);
      await press('app.equipment.import.next');
      await expectChosen(page.getByLabel('Notebooks (2)', { exact: true }), 'Notebooks');
      await press('app.equipment.import.check');
      await expect(
        said(filled(t('app.equipment.import.summary'), { create: 0, update: 0, unchanged: 2 })),
      ).toBeVisible();
      expect(await items()).toHaveLength(2);
    });
  });
}
