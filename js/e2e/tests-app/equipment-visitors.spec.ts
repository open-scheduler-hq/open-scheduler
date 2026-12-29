/**
 * A booking link from end to end (M10 spec §6.5), in English on a desktop and in German on a phone: Alice makes one for
 * a camera on its page; a visitor without an account opens it, asks, confirms on the page the email leads to, and only
 * then is there a booking; Alice reads on Approvals who it is and approves; the visitor's page says so, cancels the
 * booking and deletes their data. No request of the visitor's carries a code in its address. Until it's confirmed the
 * page the email leads to says nothing of what was entered, and "Have an account? Sign in" leads a member to the item.
 * On the narrowest phone no day or time is cut. A form still open when the link is switched off says so once it's sent.
 * Once the link's last day is over, or its item's, the list in Settings and the link's dialog say why nobody can book.
 */
import type { Page } from '@playwright/test';
import { addDays, every, linkIn, mails, PEOPLE, signedIn } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, pageOf, RUNS, tagOf } from './products';
import { textsOf } from './texts';

const EQUIPMENT = 'products.equipment';
const PLUGIN = '/plugins/products/equipment';
const ALL_DAY = [{ start: '00:00', end: '24:00' }];
const WEEK = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, ALL_DAY]));

/** The system's own day and time fields that are narrower than what they show; a phone has these, a desktop none. */
const cutFields = (page: Page) =>
  page.locator('input[type="date"], input[type="time"]').evaluateAll((inputs) =>
    inputs.flatMap((input) => {
      const copy = input.cloneNode() as HTMLInputElement;
      copy.value = (input as HTMLInputElement).value;
      copy.style.cssText = 'position: absolute; width: max-content';
      input.after(copy);
      const [has, needs] = [input, copy].map((field) => field.getBoundingClientRect().width) as [number, number];
      copy.remove();
      return needs > has + 0.5 ? [`${copy.type}: ${Math.round(needs)} px in ${Math.round(has)}`] : [];
    }),
  );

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
        every<{ id: string; status: string }>(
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
      const size = page.viewportSize();
      await page.setViewportSize({ width: 320, height: 700 });
      await expect.poll(() => cutFields(page)).toEqual([]);
      if (size) await page.setViewportSize(size);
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
      const [booking] = await bookings();
      await desk.goto(`/o/${organization}/bookings/${booking?.id}`);
      const asked = { who: t('app.visitor.person.named', { name: 'Vera Example' }), status: t('app.status.requested') };
      await expect(desk.getByText(t('app.history.entry', asked), { exact: true })).toBeVisible();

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

      // The link is switched off while somebody has its form open.
      await page.goto('about:blank');
      await page.goto(address);
      await expect(page.getByText(t('app.equipment.book.free'), { exact: true })).toBeVisible();
      await page.getByRole('textbox', { name: t('app.visitor.contact.name') }).fill('Vera Example');
      await page.getByRole('textbox', { name: t('app.visitor.contact.email') }).fill(vera);
      const { items: links } = await library<{ items: { id: string }[] }>('GET', `${PLUGIN}/links`);
      await library('PATCH', `${PLUGIN}/links/${links[0]?.id}`, { active: false });
      await page.getByRole('button', { name: t('app.equipment.book.request'), exact: true }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.visitor.book.gone'));

      // Its last day is over, then its item's: the list has the tag, and the dialog the sentence, on a small phone too.
      await desk.setViewportSize({ width: 360, height: 740 });
      const over = addDays(from, 1);
      for (const [path, body, why] of [
        [`${PLUGIN}/links/${links[0]?.id}`, { active: true, last_day: over }, 'link'],
        [`/resources/${made.id}`, { active_until: over }, 'item'],
      ] as const) {
        await library('PATCH', path, body);
        await desk.goto(`/o/${organization}/equipment/settings`);
        const listed = desk.getByRole('listitem').filter({ hasText: item });
        await expect(listed.getByText(t('app.equipment.links.ended'), { exact: true })).toBeVisible();
        await listed.getByRole('link', { name: item }).click();
        const reason = form.getByText(t(`app.equipment.links.endedSince.${why}`), { exact: true });
        await expect(form.getByRole('img')).toBeVisible();
        await expect(reason).toBeInViewport({ ratio: 1 });
        await expect(form.getByRole('checkbox', { name: t('app.equipment.links.active') })).toBeChecked();
        const wide = () => desk.evaluate(() => document.documentElement.scrollWidth);
        await expect.poll(wide).toBeLessThanOrEqual(360);
      }

      const visitCode = new URL(visit).hash.replace(/^#visit=/, '');
      expect(urls.filter((url) => url.includes(code) || url.includes(visitCode))).toEqual([]);
      await desk.context().close();
      await alice.request.dispose();
    });
  });
}
