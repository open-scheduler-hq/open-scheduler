/**
 * A booking link from end to end (M10 spec §6.5), in English on a desktop and in German on a phone: Alice makes one for
 * a camera on its page; a visitor without an account opens it, asks, confirms on the page the email leads to, and only
 * then is there a booking; Alice reads on Approvals who it is and approves; the visitor's page says so, cancels the
 * booking and deletes their data. No request of the visitor's carries a code in its address. Until it's confirmed the
 * page the email leads to says nothing of what was entered, and "Have an account? Sign in" leads a member to the item.
 */
import { addDays, every, linkIn, mails, PEOPLE, signedIn } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, pageOf, RUNS, tagOf } from './products';
import { textsOf } from './texts';

const EQUIPMENT = 'products.equipment';
const PLUGIN = '/plugins/products/equipment';
const ALL_DAY = [{ start: '00:00', end: '24:00' }];
const WEEK = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, ALL_DAY]));

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);

    test('a visitor books through a link, and an approver decides', async ({ page, browser }, info) => {
      test.setTimeout(120_000);
      const t = textsOf(run.language);
      const tag = tagOf(run.language, info).toLowerCase();
      const item = `Camera ${tag}`;
      const alice = await signedIn(PEOPLE.alice);
      const organization = await germanOrganization(alice, `Visitors ${tag}`, run.language, 'Europe/Berlin');
      await alice.app('POST', `/products/${EQUIPMENT}`, { answers: {} }, organization);
      const library = <R>(method: string, path: string, body?: unknown) =>
        alice.library<R>(method, path, body, organization);
      const { calendar_id } = await library<{ calendar_id: string }>('PUT', `${PLUGIN}/hours`, {
        weeks: [{ days: WEEK }],
      });
      await library('PATCH', `/calendars/${calendar_id}`, { holidays: [] });
      const { workspace_id, categories } = await library<{
        workspace_id: string;
        categories: { resource_type_id: string; preset: string }[];
      }>('GET', PLUGIN);
      const made = await library<{ id: string }>('POST', `${PLUGIN}/items`, {
        category_id: categories.find((category) => category.preset === 'loan')?.resource_type_id,
        name: item,
      });
      const from = addDays(new Date().toISOString().slice(0, 10), -2);
      const bookings = () =>
        every<{ status: string }>(
          alice,
          `/bookings?workspace_id=${workspace_id}&resource_id=${made.id}&from=${from}T00:00:00Z&to=${addDays(from, 60)}T00:00:00Z&`,
          organization,
        );

      // Alice makes the link on the camera's page.
      const desk = await pageOf(browser, run.use, PEOPLE.alice, t);
      await desk.goto(`/o/${organization}/r/${made.id}`);
      await desk.getByRole('button', { name: t('app.equipment.links.action'), exact: true }).click();
      const form = desk.getByRole('dialog', { name: t('app.equipment.links.of', { name: item }) });
      await expect(form.getByRole('checkbox', { name: t('app.equipment.links.approval') })).toBeChecked();
      await form.getByRole('button', { name: t('app.equipment.links.make'), exact: true }).click();
      // Exactly: the field for the privacy notice speaks of a web address.
      const shown = form.getByRole('textbox', { name: t('app.equipment.links.address'), exact: true });
      const address = await shown.inputValue();
      await expect(form.getByRole('img', { name: t('app.equipment.links.code', { name: item }) })).toBeVisible();
      const code = new URL(address).hash.replace(/^#link=/, '');
      expect(code).toMatch(/^[\w-]{22}$/);

      // For whoever has an account the link leads on to the item's own page.
      await desk.goto(address);
      await desk.getByRole('link', { name: t('app.visitor.book.inApp'), exact: true }).click();
      await expect(desk).toHaveURL(new RegExp(`/o/${organization}/r/${made.id}$`));
      await expect(desk.getByRole('heading', { level: 1 })).toContainText(item);

      // The visitor asks.
      const urls: string[] = [];
      page.on('request', (request) => urls.push(request.url()));
      const vera = `vera-${tag}@x.example`;
      await page.goto(address);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.visitor.book.title', { name: item }));
      await expect(page.getByText(t('app.equipment.book.free'), { exact: true })).toBeVisible();
      await page.getByRole('textbox', { name: t('app.visitor.contact.name') }).fill('Vera Example');
      await page.getByRole('textbox', { name: t('app.visitor.contact.email') }).fill(vera);
      await page.getByRole('textbox', { name: t('app.visitor.contact.note') }).fill('For the open day');
      await page.getByRole('button', { name: t('app.equipment.book.request'), exact: true }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.visitor.sent.title'));
      expect(await bookings()).toEqual([]);

      // The email's page books nothing by being opened, also twice.
      await expect.poll(async () => (await mails(page.request, vera)).length, { timeout: 20_000 }).toBe(1);
      const [mail] = await mails(page.request, vera);
      const visit = linkIn(mail?.text ?? '', '/visit');
      await page.goto(visit);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(item);
      await page.reload();
      await expect(page.getByText(t('app.visitor.state.unconfirmed'), { exact: true })).toBeVisible();
      await expect(page.getByText(t('app.visitor.unasked.text'), { exact: true })).toBeVisible();
      for (const entered of ['Vera Example', vera, 'For the open day'])
        await expect(page.getByText(entered)).toHaveCount(0);
      expect(await bookings()).toEqual([]);
      await page.getByRole('button', { name: t('app.visitor.visit.confirm'), exact: true }).click();
      await expect(page.getByText(t('app.visitor.state.requested'), { exact: true })).toBeVisible();
      expect((await bookings()).map((booking) => booking.status)).toEqual(['requested']);

      // Alice reads who asks, and approves.
      await desk.goto(`/o/${organization}/approvals`);
      const request = desk.getByRole('listitem').filter({ hasText: vera });
      await expect(request).toContainText(t('app.visitor.person.named', { name: 'Vera Example' }));
      await expect(request).toContainText('For the open day');
      await request.getByRole('button', { name: t('app.approvals.approve'), exact: true }).click();
      await expect(request).toHaveCount(0);

      // The visitor is told, sees it on their page, cancels, and has their data deleted.
      await expect.poll(async () => (await mails(page.request, vera)).length, { timeout: 20_000 }).toBe(2);
      await page.reload();
      await expect(page.getByText(t('app.visitor.state.confirmed'), { exact: true })).toBeVisible();
      await page.getByRole('button', { name: t('app.visitor.visit.cancel'), exact: true }).click();
      await page.getByRole('button', { name: t('app.visitor.visit.cancelYes'), exact: true }).click();
      await expect(page.getByText(t('app.visitor.state.cancelled'), { exact: true })).toBeVisible();
      expect((await bookings()).map((booking) => booking.status)).toEqual(['cancelled']);
      await page.getByRole('button', { name: t('app.visitor.kept.delete'), exact: true }).click();
      await page.getByRole('button', { name: t('app.visitor.kept.deleteYes'), exact: true }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.visitor.forgotten.title'));
      await page.reload();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.visitor.visit.gone'));

      const visitCode = new URL(visit).hash.replace(/^#visit=/, '');
      expect(urls.filter((url) => url.includes(code) || url.includes(visitCode))).toEqual([]);
      await desk.context().close();
      await alice.request.dispose();
    });
  });
}
