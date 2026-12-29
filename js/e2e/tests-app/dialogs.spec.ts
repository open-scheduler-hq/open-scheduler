/**
 * Back and a form's dialog over its list (src/ui/form-dialog.tsx, src/routing), in Chromium, WebKit and Firefox, on
 * Equipment's Catalogue: each has its own order in which a page's parts hear of Back, which a unit test can't show.
 * Back closes the dialog, but asks first when something was entered; of two dialogs it closes the one on top; and an
 * address opened by itself closes to its list. Then the forms without an address, on Leave and on Rooms: Back asks the
 * same, and so does the link at such a form's foot. "Remove allocation" in Planning asks in the place of the buttons.
 */
import { addDays, asPerson, mondayIn, PEOPLE } from './api';
import { expect, test } from './fixtures';
import { filled, germanOrganization, leaveOrganization, said, startOfDay, tagOf } from './products';
import { signIn } from './session';
import { textsOf } from './texts';
import { barOf } from './timeline';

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

test('a new workspace is chosen, asked about and made over the list', async ({ page }, info) => {
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const organization = await germanOrganization(alice, `New one ${tagOf('en', info)}`, 'en', 'Europe/Berlin');
  const list = `/o/${organization}/admin/advanced/workspaces`;
  const dialog = page.getByRole('dialog', { name: t('app.adminWorkspaces.new'), exact: true });
  const button = (key: string) => dialog.getByRole('button', { name: t(key), exact: true });
  const start = (from: string) => dialog.getByLabel(t(`app.adminWorkspaces.from.${from}`), { exact: true });
  const add = page.getByRole('link', { name: t('app.adminWorkspaces.new'), exact: true });
  const made = async () =>
    (await alice.library<{ items: unknown[] }>('GET', '/workspaces', undefined, organization)).items;

  await page.goto(list);
  await add.click();
  await expect(page).toHaveURL(`${list}/new`);

  await test.step('what is chosen stays where it is pressed, whatever comes beside or under it', async () => {
    await expect(start('installed')).toBeEnabled();
    const places = async () => [await start('installed').boundingBox(), await start('file').boundingBox()];
    const before = await places();
    expect(before.every(Boolean)).toBe(true);
    await start('installed').check();
    await expect(dialog.getByRole('region', { name: t('app.preview.heading'), exact: true })).toBeVisible();
    expect(await places()).toEqual(before);
    await start('file').check();
    expect(await places()).toEqual(before);
  });

  await test.step('Enter on a choice makes nothing', async () => {
    await start('installed').check();
    await expect(dialog.getByRole('region', { name: t('app.preview.heading'), exact: true })).toBeVisible();
    const sent: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/templates/apply')) sent.push(request.url());
    });
    await start('installed').press('Enter');
    // "Check" after it: had Enter sent the form, that would have come first.
    await button('app.adminWorkspaces.check').click();
    await expect(dialog.getByRole('status')).toBeInViewport();
    await expect(button('app.adminWorkspaces.create')).toBeInViewport({ ratio: 1 });
    expect(sent).toHaveLength(1);
    expect(await made()).toEqual([]);
  });

  await test.step('Back asks, and “Discard” leads to the list', async () => {
    await page.goBack();
    await expect(dialog).toContainText(t('app.discard.question'));
    await button('app.discard.no').click();
    await expect(page).toHaveURL(`${list}/new`);
    await page.goBack();
    await button('app.discard.yes').click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(list);
  });

  await test.step('made, it goes on to its settings, and Back leads to the list', async () => {
    await add.click();
    await dialog.getByLabel(t('app.adminWorkspaces.name'), { exact: true }).fill('Rooms');
    await button('app.adminWorkspaces.create').dblclick();
    await expect(said(page, filled(t('app.adminWorkspaces.created'), { name: 'Rooms' }))).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${list}/[0-9a-f-]{36}$`));
    expect(await made()).toHaveLength(1);
    await page.goBack();
    await expect(page).toHaveURL(list);
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('main').getByRole('link', { name: 'Rooms', exact: true })).toBeVisible();
  });
});

test('Back asks in a form that has no address too, and leaves the page only when told to', async ({ page }, info) => {
  await signIn(page, PEOPLE.alice, t);
  const organization = await leaveOrganization(`No address ${tagOf('en', info)}`);
  await page.goto(`/o/${organization}/leave/calendar`);
  await page.locator(`a[href="/o/${organization}/leave"]`).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(`/o/${organization}/leave`);
  const dialog = page.getByRole('dialog');
  const button = (key: string) => dialog.getByRole('button', { name: t(key), exact: true });
  const note = dialog.getByLabel(t('app.leave.request.note'), { exact: true });
  await page
    .getByRole('button', { name: t('app.leave.home.record'), exact: true })
    .first()
    .click();
  await note.fill('Porto');
  for (const _ of ['once', 'again']) {
    await page.goBack();
    await expect(dialog).toContainText(t('app.discard.question'));
    await button('app.discard.no').click();
    await expect(note).toHaveValue('Porto');
    await expect(page).toHaveURL(`/o/${organization}/leave`);
  }
  await page.goBack();
  await button('app.discard.yes').click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/o/${organization}/leave/calendar`));
});

test('the link at a form’s foot is in view with the buttons, and asks before it leads away', async ({ page }, info) => {
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const organization = await germanOrganization(alice, `Foot ${tagOf('en', info)}`, 'en', 'Europe/Berlin');
  await alice.app('POST', '/products/products.equipment', { answers: {} }, organization);
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  const { categories } = await library<{
    categories: { resource_type_id: string; booking_type_id: string; preset: string }[];
  }>('GET', '/plugins/products/equipment');
  const rooms = categories.find(({ preset }) => preset === 'room');
  const room = await library<{ id: string }>('POST', '/plugins/products/equipment/items', {
    category_id: rooms?.resource_type_id,
    name: 'Ada',
    capacity: 1,
  });
  const day = mondayIn(1); // not tomorrow: rooms are closed on a weekend
  const made = await library<{ id: string }>('POST', '/bookings', {
    booking_type_id: rooms?.booking_type_id,
    start: `${day}T09:00:00Z`,
    end: `${day}T11:00:00Z`,
    resources: [{ resource_id: room.id }],
  });
  await page.goto(`/o/${organization}/equipment/calendar?show=timeline&view=day&date=${day}`);
  await barOf(page, made.id).first().click();
  const dialog = page.getByRole('dialog', { name: t('app.equipment.change.title') });
  const button = (key: string) => dialog.getByRole('button', { name: t(key), exact: true });
  const link = dialog.getByRole('link', { name: t('app.equipment.change.page'), exact: true });
  const note = dialog.getByLabel(t('app.equipment.book.note'), { exact: true });
  await expect(note).toBeVisible();
  for (const place of ['start', 'end'] as const) {
    await dialog.locator('.dialog-body').evaluate((body, to) => {
      body.scrollTop = to === 'start' ? 0 : body.scrollHeight;
    }, place);
    for (const control of [button('app.equipment.change.submit'), button('app.cancel'), link]) {
      await expect(control).toBeInViewport({ ratio: 1 });
    }
  }
  await note.fill('Porto');
  await link.click();
  await expect(dialog).toContainText(t('app.discard.question'));
  await button('app.discard.no').click();
  await expect(note).toHaveValue('Porto');
  await link.click();
  await button('app.discard.yes').click();
  // The booking's details take the form's place, over the same timeline; Back leads to it.
  const details = page.getByRole('dialog', { name: 'Ada', exact: true });
  await expect(details.getByRole('button', { name: t('app.booking.cancel'), exact: true })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/equipment/calendar\\?.*booking=${made.id}$`));
  await page.goBack();
  await expect(details).toHaveCount(0);
  await expect(barOf(page, made.id).first()).toBeVisible();
  // So does the focus, into the element that draws the timeline.
  const focused = () =>
    page.evaluate(() => {
      const inside = document.activeElement?.shadowRoot?.activeElement;
      return inside?.closest('[data-event-id]')?.getAttribute('data-event-id') ?? null;
    });
  await expect.poll(focused).toContain(made.id);

  // A room's name opens the room, with a click or Enter; closed, the focus is on the name again.
  const name = page.locator('os-timeline .os-open-resource').getByText('Ada', { exact: true });
  const about = page.getByRole('dialog', { name: 'Ada', exact: true });
  const onItsName = () =>
    page.evaluate(() => {
      const inside = document.activeElement?.shadowRoot?.activeElement;
      return inside?.closest('.b-tree-cell')?.textContent?.trim() ?? null;
    });
  for (const how of ['click', 'Enter'] as const) {
    if (how === 'click') await name.click();
    else await page.keyboard.press(how);
    await expect(about.getByText('The next 14 days', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/equipment/calendar\\?.*resource=${room.id}$`));
    await about.getByRole('button', { name: t('app.close'), exact: true }).click();
    await expect(about).toHaveCount(0);
    await expect.poll(onItsName).toBe('Ada');
  }
});

test('a button at a form’s foot asks in the place of all of them', async ({ page }, info) => {
  const zone = 'Europe/Berlin';
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const organization = await germanOrganization(alice, `Remove ${tagOf('en', info)}`, 'en', zone);
  await alice.app('POST', '/products/products.planning', { answers: {} }, organization);
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  const names = { name: 'Clara', project: 'Website' };
  const clara = await library<{ id: string }>('POST', '/plugins/products/people', {
    name: names.name,
    fields: { joined: '2020-01-01' },
  });
  const project = await library<{ booking_type_id: string }>('POST', '/plugins/products/planning/projects', {
    name: names.project,
    status: 'active',
  });
  const monday = mondayIn(1);
  const made = await library<{ id: string }>('POST', '/bookings', {
    booking_type_id: project.booking_type_id,
    start: startOfDay(monday, zone),
    end: startOfDay(addDays(monday, 5), zone),
    resources: [{ resource_id: clara.id, amount: 6 }],
    booked_for: null,
  });
  await page.goto(`/o/${organization}/planning?date=${monday}`);
  const dialog = page.getByRole('dialog', { name: t('app.planning.change.title') });
  // The timeline may still be reading, and moves what is pressed.
  await expect(async () => {
    // One that opened late lies over the bar: another press would only hit the dialog.
    if (!(await dialog.isVisible())) {
      const bar = barOf(page, made.id).first();
      await bar.evaluate((element) => element.scrollIntoView({ block: 'center', inline: 'center' }));
      await bar.click({ position: { x: 8, y: 8 }, timeout: 1_000 });
    }
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  const button = (key: string) => dialog.getByRole('button', { name: t(key), exact: true });
  const [save, cancel, remove] = [
    button('app.planning.change.submit'),
    button('app.cancel'),
    button('app.planning.change.remove'),
  ];
  const [yes, no] = [button('app.planning.change.removeConfirm'), button('app.keep')];
  for (const back of [() => no.click(), () => page.keyboard.press('Escape')]) {
    await remove.click();
    await expect(
      dialog.getByRole('group', { name: filled(t('app.planning.change.removeQuestion'), names) }),
    ).toBeVisible();
    await expect(no).toBeFocused();
    for (const answer of [yes, no]) await expect(answer).toBeInViewport({ ratio: 1 });
    for (const away of [save, cancel, remove]) await expect(away).toBeHidden();
    await back();
    await expect(yes).toHaveCount(0);
    await expect(remove).toBeFocused();
    for (const again of [save, cancel, remove]) await expect(again).toBeInViewport({ ratio: 1 });
  }
  await remove.click();
  await yes.click();
  await expect(dialog).toHaveCount(0);
  await expect(said(page, filled(t('app.planning.change.removed'), names))).toBeVisible();
});
