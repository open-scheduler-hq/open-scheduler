/**
 * Back and a form's dialog over its list (src/ui/form-dialog.tsx, src/routing), in Chromium, WebKit and Firefox, on
 * Equipment's Catalogue: each has its own order in which a page's parts hear of Back, which a unit test can't show.
 * Back closes the dialog, but asks first when something was entered; of two dialogs it closes the one on top; and an
 * address opened by itself closes to its list.
 */
import { asPerson, PEOPLE } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, tagOf } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');

test('Back asks before it drops what was entered in a dialog', async ({ page }, info) => {
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const organization = await germanOrganization(alice, `Dialogs ${tagOf('en', info)}`, 'en', 'Europe/Berlin');
  await alice.app('POST', '/products/products.equipment', { answers: {} }, organization);
  const { categories } = await alice.library<{ categories: { resource_type_id: string; preset: string }[] }>(
    'GET',
    '/plugins/products/equipment',
    undefined,
    organization,
  );
  const item = await alice.library<{ id: string }>(
    'POST',
    '/plugins/products/equipment/items',
    { category_id: categories.find(({ preset }) => preset === 'loan')?.resource_type_id, name: 'Laptop', capacity: 1 },
    organization,
  );
  const list = `/o/${organization}/equipment/catalogue`;
  const named = (name: string) => page.getByRole('dialog', { name, exact: true });
  const dialog = named(t('app.equipment.admin.newItem'));
  const over = named(t('app.equipment.admin.newCategory'));
  const button = (key: string) => dialog.getByRole('button', { name: t(key), exact: true });
  const name = dialog.getByLabel(t('app.equipment.catalogue.name'), { exact: true });
  const add = page.getByRole('link', { name: t('app.equipment.catalogue.addItem'), exact: true });

  await page.goto(list);
  await test.step('nothing entered: Back closes it', async () => {
    await add.click();
    await expect(name).toBeVisible();
    await expect(page).toHaveURL(`${list}?item=new`);
    await page.goBack();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(list);
  });

  await test.step('something entered: Back asks, as often as it is pressed', async () => {
    await add.click();
    await name.fill('Camera');
    for (const _ of ['once', 'again']) {
      await page.goBack();
      await expect(dialog).toContainText(t('app.discard.question'));
      await expect(page).toHaveURL(`${list}?item=new`);
      await button('app.discard.no').click();
      await expect(name).toHaveValue('Camera');
    }
    await page.goBack();
    await button('app.discard.yes').click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(list);
    await page.goForward();
    await expect(name).toHaveValue('');
  });

  await test.step('a dialog over it: Back closes that one alone', async () => {
    await name.fill('Camera');
    await button('app.equipment.catalogue.addCategory').click();
    await expect(over).toBeVisible();
    await page.goBack();
    await expect(over).toHaveCount(0);
    await expect(name).toHaveValue('Camera');
    await expect(page).toHaveURL(`${list}?item=new`);
    await button('app.cancel').click();
    await button('app.discard.yes').click();
    await expect(page).toHaveURL(list);
  });

  await test.step('Forward after it was cancelled: it can be saved, once, and closes', async () => {
    await page.goForward();
    await name.fill('Tripod');
    const sent: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/equipment/items')) sent.push(request.url());
    });
    await button('app.equipment.catalogue.createItem').dblclick();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(list);
    await expect(page.getByRole('link', { name: 'Tripod', exact: true })).toBeFocused();
    expect(sent).toHaveLength(1);
  });

  await test.step('its address opened by itself: closed, the list is under it', async () => {
    await page.goto(`${list}?item=${item.id}`);
    const saved = named(t('app.editNamed', { name: 'Laptop' }));
    await saved.getByRole('button', { name: t('app.cancel'), exact: true }).click();
    await expect(saved).toHaveCount(0);
    await expect(page).toHaveURL(list);
    await expect(page.getByRole('link', { name: 'Laptop', exact: true })).toBeVisible();
  });
});
