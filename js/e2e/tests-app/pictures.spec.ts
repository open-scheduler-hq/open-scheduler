/**
 * Pictures, a resource's page and QR codes in the app (M8 spec §6, done-when 7), in English and
 * in German. Alice, the organization's admin, gives a resource type a picture field in its editor and makes a
 * microscope with a picture: an SVG, an HTML file named `.png` and a 6 MiB file are refused with their messages, a
 * PNG is taken. The timeline's tooltip and the resource's page show it. The workspace's QR page has one code per
 * resource. A permalink opened signed out leads to sign-in and back to the resource's page.
 */
import type { Page } from '@playwright/test';
import { openSection } from './admin';
import { every, PEOPLE, readSeed, signedIn } from './api';
import { choose } from './controls';
import { expect, test, watch } from './fixtures';
import { signIn } from './session';
import { type Language, textsOf } from './texts';
import { treeRows } from './timeline';

const AREA = 'app.admin.title';

/** A 1 × 1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

function heading(page: Page) {
  return page.getByRole('heading', { level: 1 });
}

/** A message's start, before its first colon: the part without the server's numbers. */
function opening(message: string): string {
  return message.split(':')[0] ?? message;
}

test('a picture is uploaded on the admin form, shows in the tooltip and on the page, and the codes print', async ({
  page,
  browser,
  locale,
  viewport,
  baseURL,
}, info) => {
  test.slow();
  const project = info.project.name;
  const run = info.retry + 1 + 10 * info.repeatEachIndex; // unique under --repeat-each too
  const language: Language = locale?.startsWith('de') ? 'de' : 'en';
  const t = textsOf(language);
  const org = readSeed().organization;
  const alice = await signedIn(PEOPLE.alice);
  const typeName = `Camera ${project} ${run}`;
  const microscope = `Scope ${project} ${run}`;
  const workspace = await alice.library<{ id: string }>(
    'POST',
    '/workspaces',
    { name: `Imaging ${project} ${run}`, time_zone: 'UTC' },
    org,
  );

  // A resource type with a picture field, made in its editor.
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${org}/admin/organization`);
  await openSection(page, AREA, 'app.admin.resourceTypes', t);
  await page.getByRole('link', { name: t('app.resourceTypes.new'), exact: true }).click();
  const newType = page.getByRole('dialog', { name: t('app.resourceTypes.new') });
  await newType.getByLabel(t('app.resourceTypes.name'), { exact: true }).fill(typeName);
  await newType.getByRole('button', { name: t('app.fieldDefs.add'), exact: true }).click();
  const field = newType.getByRole('group', { name: t('app.fieldDefs.row', { n: 1 }) });
  await field.getByLabel(t('app.fieldDefs.label'), { exact: true }).fill('Photo');
  await choose(field.getByLabel(t('app.fieldDefs.type'), { exact: true }), { value: 'image' });
  await newType.getByRole('button', { name: t('app.resourceTypes.create'), exact: true }).click();
  await expect(newType).toHaveCount(0);
  await expect(page.getByRole('link', { name: typeName, exact: true })).toBeFocused();

  // A microscope of that type: three files refused, each with its message; a PNG taken and shown.
  await openSection(page, AREA, 'app.admin.resources', t);
  await page.getByRole('link', { name: t('app.resources.new'), exact: true }).click();
  const adding = page.getByRole('dialog', { name: t('app.resources.new') });
  await choose(adding.getByLabel(t('app.resources.type'), { exact: true }), typeName);
  await adding.getByLabel(t('app.resources.name'), { exact: true }).fill(microscope);
  const picker = adding.locator('.custom-fields .os-image-field');
  const chooseButton = picker.getByLabel(t('ui.form.image_choose'), { exact: true });
  const error = adding.locator('.custom-fields .os-image-error');
  const refusals: [{ name: string; mimeType: string; buffer: Buffer }, string][] = [
    [
      { name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') },
      t('files.not_an_image'), // a type the server doesn't take goes as bytes, which it reads
    ],
    [
      { name: 'page.png', mimeType: 'image/png', buffer: Buffer.from('<!doctype html><title>x</title>') },
      t('files.not_an_image'),
    ],
    [
      { name: 'huge.png', mimeType: 'image/png', buffer: Buffer.concat([PNG, Buffer.alloc(6 * 1024 * 1024)]) },
      opening(t('files.too_large')),
    ],
  ];
  for (const [file, message] of refusals) {
    await chooseButton.setInputFiles(file);
    await expect(error).toBeVisible();
    await expect(error).toContainText(message);
  }
  await chooseButton.setInputFiles({ name: 'scope.png', mimeType: 'image/png', buffer: PNG });
  await expect(error).toBeHidden();
  await expect(picker.locator('img')).toHaveAttribute('src', /^blob:/);
  await adding.getByRole('button', { name: t('app.resources.create'), exact: true }).click();
  await expect(adding).toHaveCount(0);
  await expect(page.getByRole('link', { name: microscope, exact: true })).toBeFocused();
  const resources = await every<{
    id: string;
    name: string;
    resource_type_id: string;
    fields: Record<string, unknown>;
  }>(alice, '/resources?limit=1000', org);
  const made = resources.find((resource) => resource.name === microscope);
  expect(typeof made?.fields.photo).toBe('string');
  const id = made?.id ?? '';

  // The microscope and a second resource without a picture in the workspace's tree.
  const second = await alice.library<{ id: string }>(
    'POST',
    '/resources',
    { resource_type_id: made?.resource_type_id ?? '', name: `${microscope} B` },
    org,
  );
  for (const [position, resource] of [id, second.id].entries()) {
    await alice.library('POST', `/workspaces/${workspace.id}/nodes`, { resource_id: resource, position }, org);
  }

  await alice.library('POST', '/booking-types', { workspace_id: workspace.id, name: 'Session' }, org);

  // The timeline's tooltip shows the picture.
  await page.goto(`/o/${org}/w/${workspace.id}?view=timeline`);
  await treeRows(page)
    .filter({ hasText: new RegExp(`^\\s*${microscope}\\s*$`) })
    .locator('.b-tree-cell')
    .hover();
  await expect(page.locator('.os-resource-tooltip img.os-resource-tip-picture')).toHaveAttribute('src', /^blob:/);

  // The resource's page shows it too, and "Book" opens the workspace's form for it.
  await page.goto(`/o/${org}/r/${id}`);
  await expect(heading(page)).toHaveText(microscope);
  const shown = page.getByRole('img', { name: microscope, exact: true });
  await expect(shown).toHaveAttribute('src', /^blob:/);
  expect(await shown.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  await page
    .getByRole('button', { name: t('app.resource.bookIn', { workspace: `Imaging ${project} ${run}` }) })
    .click();
  const form = page.getByRole('dialog', { name: t('app.workspace.newBooking') });
  // Untouched it goes without a word; with something entered it asks, and "Keep editing" is back in the field.
  const words = form.getByLabel(t('ui.description'), { exact: true });
  await expect(words).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(form).toBeHidden();
  await page
    .getByRole('button', { name: t('app.resource.bookIn', { workspace: `Imaging ${project} ${run}` }) })
    .click();
  await words.fill('For the course');
  await page.keyboard.press('Escape');
  await form.getByRole('button', { name: t('app.discard.no') }).click();
  await expect(words).toHaveValue('For the course');
  await expect(words).toBeFocused();
  await page.keyboard.press('Escape');
  await form.getByRole('button', { name: t('app.discard.yes') }).click();
  await expect(form).toBeHidden();

  // The QR page has a code per resource of the tree, each with its name.
  await page.goto(`/o/${org}/admin/advanced/workspaces/${workspace.id}/qr`);
  await expect(heading(page)).toHaveText(t('app.workspaceAdmin.qr'));
  const codes = page.locator('.qr-sheet figure');
  await expect(codes).toHaveCount(2);
  await expect(codes.locator('.qr-name')).toHaveText([microscope, `${microscope} B`]);
  await expect(codes.first().locator('.qr-link')).toHaveText(new RegExp(`/o/${org}/r/${id}$`));
  // On paper the codes stand alone: the header, the sidebar and, at a phone's width, the bar stay off it.
  const own = page.viewportSize();
  for (const width of [390, own?.width ?? 1400]) {
    await page.setViewportSize({ width, height: 800 });
    const frame = [
      page
        .locator('header')
        .filter({ has: page.getByRole('button', { name: 'Alice', exact: true, includeHidden: true }) }),
      page.getByRole('navigation', { name: t('app.nav.label'), includeHidden: true }),
    ];
    for (const part of frame) await expect(part).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    for (const part of frame) await expect(part).toBeHidden();
    await expect(codes.first()).toBeVisible();
    await page.emulateMedia({ media: 'screen' });
  }

  // A permalink opened signed out: sign in, then back on the resource's page.
  const fresh = await browser.newContext({ baseURL, locale, viewport });
  const phone = await fresh.newPage();
  await watch(phone);
  await phone.goto(`/o/${org}/r/${id}`);
  await expect(phone).toHaveURL(/\/sign-in\?next=/);
  await phone.getByLabel(t('app.signIn.email')).fill(PEOPLE.alice.email);
  await phone.getByLabel(t('app.signIn.password'), { exact: true }).fill(PEOPLE.alice.password);
  await phone.getByRole('button', { name: t('app.signIn.submit'), exact: true }).click();
  await expect(phone).toHaveURL(new RegExp(`/o/${org}/r/${id}$`));
  await expect(heading(phone)).toHaveText(microscope);
  await fresh.close();
});
