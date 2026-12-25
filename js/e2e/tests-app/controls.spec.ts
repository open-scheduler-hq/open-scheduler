/**
 * The app's own lists, days and times in real browsers (M11): typed as each place writes them, in English, British
 * English and German; a day typed halfway or one that doesn't exist, which the form stops at and doesn't send; and in a
 * dialog, Escape, which closes only what is open in it, then the dialog, with the focus back at what opened it. The
 * desktops (Chromium, Firefox) have a mouse and MUI's pickers, the iPhone the system's own controls.
 */
import type { Locator, Page, Request } from '@playwright/test';
import { type Api, PEOPLE, signedIn } from './api';
import { choicesOf, choose, dayOf, expectChosen, expectDay, setDay } from './controls';
import { expect, test } from './fixtures';
import { germanOrganization, productWorkspace } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const LEAVE = 'products.leave';

const PLACES = [
  {
    locale: 'en-US',
    language: 'en',
    // As typed: the parts one after another, without what stands between them.
    typed: '030420270930a',
    impossible: '02312027',
    half: '03',
    format: 'MM/DD/YYYY hh:mm aa',
    day: 'MM/DD/YYYY',
  },
  {
    locale: 'en-GB',
    language: 'en',
    typed: '040320270930',
    impossible: '31022027',
    half: '04',
    format: 'DD/MM/YYYY hh:mm',
    day: 'DD/MM/YYYY',
  },
  {
    locale: 'de-DE',
    language: 'de',
    typed: '040320270930',
    impossible: '31022027',
    half: '04',
    format: 'TT.MM.JJJJ hh:mm',
    day: 'TT.MM.JJJJ',
  },
] as const;

/** An organization with Leave and Alice in its People: one for the file and browser. */
const made = new Map<string, Promise<{ organization: string; workspace: string }>>();
function withLeave(tag: string) {
  const found =
    made.get(tag) ??
    (async () => {
      const alice: Api = await signedIn(PEOPLE.alice);
      const organization = await germanOrganization(alice, `Controls ${tag}`, 'en', 'Europe/Berlin');
      await alice.app('POST', `/products/${LEAVE}`, { answers: {} }, organization);
      await alice.library(
        'POST',
        '/plugins/products/people',
        { name: 'Alice', fields: { joined: '2020-01-01' } },
        organization,
      );
      return { organization, workspace: await productWorkspace(alice, organization, LEAVE) };
    })();
  made.set(tag, found);
  return found;
}

/** Types into a field from its first part on, as a person does who doesn't look at the parts. */
async function type(page: Page, field: Locator, keys: string): Promise<void> {
  await field.getByRole('spinbutton').first().click();
  await page.keyboard.type(keys);
}

for (const place of PLACES) {
  test.describe(place.locale, () => {
    test.use({ locale: place.locale });

    test('days and times are typed as they are written there, and one that isn’t whole stops the form', async ({
      page,
      hasTouch,
    }, info) => {
      test.skip(Boolean(hasTouch), 'with a finger they are the system’s own');
      const t = textsOf(place.language);
      const { organization, workspace } = await withLeave(`${info.project.name}${info.retry}`);
      const creates = (request: Request) => request.method() === 'POST' && /blocked-periods/.test(request.url());
      let sent = 0;
      page.on('request', (request) => {
        if (creates(request)) sent += 1;
      });
      await signIn(page, PEOPLE.alice, t);
      await page.goto(`/o/${organization}/admin/advanced/workspaces/${workspace}/blocked-periods/new`);
      await page.getByLabel(t('app.blocked.name'), { exact: true }).fill(`Inventory ${place.locale}`);
      const create = page.getByRole('button', { name: t('app.blocked.create'), exact: true });

      // A day that doesn't exist, then half of one: said at the field, in its own words, and nothing is sent.
      const first = page.getByLabel(t('app.blocked.firstDay'), { exact: true });
      for (const keys of [place.impossible, place.half]) {
        await first.getByRole('spinbutton').first().click();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.press('Delete');
        await page.keyboard.type(keys);
        await create.click();
        await expect(page.getByText(t('app.field.dayInvalid', { format: place.day }), { exact: true })).toBeVisible();
        await expect(first).toHaveAttribute('aria-invalid', 'true');
        await expect(first.locator(':focus')).toHaveCount(1);
        expect(await dayOf(first)).toBe('');
      }
      expect(sent).toBe(0);

      await page.getByLabel(t('app.blocked.allDay'), { exact: true }).uncheck();
      const start = page.getByLabel(t('app.blocked.start'), { exact: true });
      const end = page.getByLabel(t('app.blocked.end'), { exact: true });
      await type(page, start, place.typed);
      await expectDay(start, '2027-03-04T09:30');
      await type(page, end, place.half);
      await create.click();
      await expect(page.getByText(t('app.field.dayInvalid', { format: place.format }), { exact: true })).toBeVisible();
      await setDay(end, '2027-03-05T18:00');
      await expect(page.getByText(t('app.field.dayInvalid', { format: place.format }), { exact: true })).toHaveCount(0);
      const answer = page.waitForResponse((response) => creates(response.request()));
      await create.click();
      const { start: from, end: to } = (await (await answer).json()) as { start: string; end: string };
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Inventory ${place.locale}`);
      expect(sent).toBe(1);
      // Berlin's 09:30, whatever the browser's own zone (the tests' is UTC).
      expect([from, to].map((at) => new Date(at).toISOString())).toEqual([
        '2027-03-04T08:30:00.000Z',
        '2027-03-05T17:00:00.000Z',
      ]);
    });
  });
}

test('the mouse wheel over a number field scrolls the page and leaves the number alone', async ({
  page,
  isMobile,
}, info) => {
  test.skip(isMobile, 'a phone has no wheel');
  const t = textsOf('en');
  const { organization } = await withLeave(`${info.project.name}${info.retry}`);
  await page.setViewportSize({ width: 1000, height: 500 });
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/leave/settings`);
  const most = page.getByLabel(t('app.leave.settings.maxAwayPeople'), { exact: true });
  await most.fill('8');
  await most.hover();
  const before = await page.evaluate(() => window.scrollY);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before);
  await expect(most).toHaveValue('8');
});

test('in a dialog, Escape closes what is open in it, then the dialog, and the focus is back at its button', async ({
  page,
}, info) => {
  const t = textsOf('en');
  const { organization } = await withLeave(`${info.project.name}${info.retry}`);
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/leave/calendar`);
  const record = page.getByRole('button', { name: t('app.leave.home.record'), exact: true });
  const dialog = page.getByRole('dialog', { name: t('app.leave.home.record') });
  await record.click();
  await expect(dialog).toBeVisible();

  const who = dialog.getByLabel(t('app.leave.request.for'));
  await choose(who, 'Alice');
  await expectChosen(who, 'Alice');
  const first = dialog.getByLabel(t('app.leave.request.first'));
  await setDay(first, '2027-03-04');
  if (!info.project.use.hasTouch) {
    // Reading the choices opens the list, and closes it with Escape.
    expect(await choicesOf(who)).toContain('Alice');
    await expect(who).toBeFocused();
    await expect(dialog).toBeVisible();
    // The calendar opens at the day, and the arrow keys and Enter pick the next one.
    const open = first.locator('xpath=ancestor::*[@data-field][1]').getByRole('button', { name: /^Choose date/ });
    await open.click();
    const calendar = page.getByRole('dialog').filter({ has: page.getByRole('grid') });
    await expect(calendar).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(calendar).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expectDay(first, '2027-03-04');
    await open.click();
    await expect(calendar.getByRole('gridcell', { selected: true })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await expect(calendar).toHaveCount(0);
    await expectDay(first, '2027-03-05');
  }

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(record).toBeFocused();

  // The button that leaves it, too.
  await record.click();
  await dialog.getByRole('button', { name: t('app.close'), exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(record).toBeFocused();
});
