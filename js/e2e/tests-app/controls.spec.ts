/**
 * The app's own lists, days and times in real browsers (M11): typed as each place writes them, in English, British
 * English and German; a day typed halfway or one that doesn't exist, which the form stops at and doesn't send; and in a
 * dialog, Escape, which closes only what is open in it, then the dialog, with the focus back at what opened it, and the
 * browser's Back, which asks before what was entered is lost; and a colour's field, as high as the others, with a small
 * swatch whose edge is seen around any colour in both themes. The desktops (Chromium, Firefox) have a mouse and MUI's
 * pickers, the iPhone the system's own controls.
 */
import type { Locator, Page, Request } from '@playwright/test';
import { closedSaying, openedOver } from './admin';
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
      const form = await openedOver(page, t('app.blocked.new'));
      await form.getByLabel(t('app.blocked.name'), { exact: true }).fill(`Inventory ${place.locale}`);
      const create = form.getByRole('button', { name: t('app.blocked.create'), exact: true });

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
      await closedSaying(page, t('app.admin.added', { name: `Inventory ${place.locale}` }));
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

test('in a dialog, Escape closes what is open in it, then asks and leaves, and the focus is back at its button', async ({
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

  // What was chosen isn't dropped without a question; Escape again goes back to it.
  await page.keyboard.press('Escape');
  await expect(dialog).toContainText(t('app.discard.question'));
  await page.keyboard.press('Escape');
  await expect(dialog).not.toContainText(t('app.discard.question'));
  await expectChosen(who, 'Alice');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: t('app.discard.yes'), exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(record).toBeFocused();

  // The button that leaves it too, and at once: nothing was entered.
  await record.click();
  await dialog.getByRole('button', { name: t('app.close'), exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(record).toBeFocused();
});

test('Back asks before it drops what was entered in a dialog, and closes one without changes', async ({
  page,
}, info) => {
  const t = textsOf('en');
  const { organization } = await withLeave(`${info.project.name}${info.retry}`);
  await signIn(page, PEOPLE.alice, t);
  const list = `/o/${organization}/admin/advanced/resource-types`;
  await page.goto(list);
  const add = page.getByRole('link', { name: t('app.resourceTypes.new'), exact: true });
  await add.click();
  const dialog = await openedOver(page, t('app.resourceTypes.new'));
  await expect(page).toHaveURL(new RegExp(`${list}/new$`));
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${list}$`));

  await add.click();
  const name = dialog.getByLabel(t('app.resourceTypes.name'), { exact: true });
  await name.fill('Bench');
  await page.goBack();
  await expect(dialog.getByText(t('app.discard.question'))).toBeVisible();
  await dialog.getByRole('button', { name: t('app.discard.no'), exact: true }).click();
  await expect(name).toHaveValue('Bench');
  await expect(name).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`${list}/new$`));

  await page.goBack();
  await dialog.getByRole('button', { name: t('app.discard.yes'), exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${list}$`));
  await expect(add).toBeVisible();
});

/** What `part` paints along its middle: a pixel's red, green and blue after the other, from its left edge on. */
async function paintedAlong(part: Locator): Promise<number[][]> {
  const shot = await part.screenshot({ scale: 'css' });
  return part.evaluate(async (_, data) => {
    const bytes = Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0));
    const picture = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = picture.width;
    canvas.height = picture.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('no canvas');
    context.drawImage(picture, 0, 0);
    const line = context.getImageData(0, Math.floor(picture.height / 2), picture.width, 1).data;
    return Array.from({ length: picture.width }, (_, x) => [...line.slice(x * 4, x * 4 + 3)]);
  }, shot.toString('base64'));
}

/** The contrast of two colours, as WCAG counts it. */
function contrast(a: readonly number[], b: readonly number[]): number {
  const light = (color: readonly number[]) => {
    const [red = 0, green = 0, blue = 0] = color.map((part) => {
      const share = part / 255;
      return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [less = 0, more = 0] = [light(a), light(b)].sort((x, y) => x - y);
  return (more + 0.05) / (less + 0.05);
}

for (const scheme of ['light', 'dark'] as const) {
  test(`a colour’s field is as high as the others, its small swatch seen in any colour (${scheme})`, async ({
    page,
    browserName,
  }, info) => {
    const t = textsOf('en');
    const { organization, workspace } = await withLeave(info.project.name);
    await page.emulateMedia({ colorScheme: scheme });
    await signIn(page, PEOPLE.alice, t);
    await page.goto(`/o/${organization}/admin/advanced/workspaces/${workspace}/booking-types/new`);
    const boxOf = (name: string) =>
      page.getByLabel(name, { exact: true }).locator('xpath=ancestor::*[contains(@class, "MuiInputBase-root")][1]');
    const color = page.getByLabel(t('app.bookingTypes.color'), { exact: true });
    const box = boxOf(t('app.bookingTypes.color'));
    await expect(box).toBeVisible();
    const height = async (part: Locator) => (await part.boundingBox())?.height;
    expect(await height(box)).toBe(await height(boxOf(t('app.bookingTypes.name'))));

    await color.fill('#c2410c');
    await expect(box.locator('.color-code')).toHaveText('#C2410C');
    // For a screenshot Playwright adds a style element to a page in WebKit, which the pages' policy refuses.
    if (browserName === 'webkit') return;

    const ground = (await paintedAlong(box))[6] ?? [];
    const hex = `#${ground.map((part) => part.toString(16).padStart(2, '0')).join('')}`;
    // White, the ground's own colour, and one like neither.
    for (const value of ['#ffffff', hex, '#c2410c']) {
      await color.fill(value);
      await expect(box.locator('.color-code')).toHaveText(value.toUpperCase());
      const line = await paintedAlong(box);
      const edges = line.slice(0, 40).flatMap((pixel, x) => (x > 4 && contrast(pixel, ground) >= 3 ? [x] : []));
      const [first = Number.NaN, last = Number.NaN] = [edges[0], edges.at(-1)];
      expect({ value, first: first >= 8 && first <= 16, wide: last - first }).toEqual({ value, first: true, wide: 19 });
      const middle = line[Math.round((first + last) / 2)] ?? [];
      const wanted = [1, 3, 5].map((at) => Number.parseInt(value.slice(at, at + 2), 16));
      for (const [at, part] of wanted.entries()) expect(Math.abs((middle[at] ?? 999) - part)).toBeLessThanOrEqual(3);
    }
  });
}

test('in a dialog, what stands over the answer stays under the pointer when it comes', async ({
  page,
  isMobile,
}, info) => {
  test.skip(isMobile, 'a phone’s dialog fills the screen, and its days are the system’s own');
  const t = textsOf('en');
  const { organization } = await withLeave(`${info.project.name}${info.retry}`);
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/leave/calendar`);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // Refused for three reasons, a line each: more than the room an answer has from the start.
  const reasons = ['Stocktaking', 'Fair', 'Moving'].map((name) => ({
    path: ['start'],
    code: 'booking.blocked',
    params: { name, start: '2027-03-04T08:00:00Z', end: '2027-03-05T17:00:00Z' },
  }));
  await page.route(/\/bookings\?dry_run=true/, async (route) => {
    await held;
    await route.fulfill({
      status: 422,
      contentType: 'application/problem+json',
      body: JSON.stringify({ type: 'about:blank', title: '', status: 422, code: 'validation_failed', errors: reasons }),
    });
  });
  await page.getByRole('button', { name: t('app.leave.home.record'), exact: true }).click();
  const dialog = page.getByRole('dialog', { name: t('app.leave.home.record') });
  await choose(dialog.getByLabel(t('app.leave.request.for')), 'Alice');
  const asked = page.waitForRequest(/dry_run=true/);
  const first = dialog.getByLabel(t('app.leave.request.first'));
  await setDay(first, '2027-03-04');
  await asked;

  const open = first.locator('xpath=ancestor::*[@data-field][1]').getByRole('button', { name: /^Choose date/ });
  // What stands over the answer; the buttons under it make room for it.
  const places = () =>
    dialog.evaluate((node) => {
      const answer = node.querySelector('[role="status"]') as HTMLElement;
      return [...node.querySelectorAll('button')]
        .filter((button) => button.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING)
        .map((button) => {
          const { x, y } = button.getBoundingClientRect();
          return `${button.getAttribute('aria-label') ?? button.textContent}: ${Math.round(x)}, ${Math.round(y)}`;
        });
    });
  await open.hover();
  const before = await places();
  expect(before.length).toBeGreaterThan(4);
  // The preview comes between the button's press and its release.
  await page.mouse.down();
  release();
  await expect(dialog.getByRole('status')).toContainText('Moving');
  expect(await places()).toEqual(before);
  await page.mouse.up();
  await expect(page.getByRole('dialog').filter({ has: page.getByRole('grid') })).toBeVisible();
});

test('an answer that comes while text goes into a search box leaves the text there, and it is searched for', async ({
  page,
}, info) => {
  const t = textsOf('en');
  const { organization } = await withLeave(`${info.project.name}${info.retry}`);
  await signIn(page, PEOPLE.alice, t);
  // Safari can let an answer wait until the page next runs a script, which may be the first listener that hears of the
  // text: what waited runs as soon as that one is done, before the others. Here the list's answer always waits so.
  await page.addInitScript(() => {
    const waiting: (() => void)[] = [];
    const real = window.fetch.bind(window);
    window.fetch = async (...asked) => {
      const answer = await real(...asked);
      const url = asked[0] instanceof Request ? asked[0].url : String(asked[0]);
      if (!url.includes('/products/people?') || url.includes('q=')) return answer;
      const body = await answer.text();
      Object.assign(answer, { text: async () => body, json: async () => JSON.parse(body) });
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
        document.documentElement.dataset.waiting = 'yes';
      });
      return answer;
    };
    const add = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      if (!listener || (type !== 'beforeinput' && type !== 'input')) return add.call(this, type, listener, options);
      const heard = function (this: unknown, event: Event) {
        if (typeof listener === 'function') listener.call(this as EventTarget, event);
        else listener.handleEvent(event);
        for (const go of waiting.splice(0)) go();
      };
      return add.call(this, type, heard, options);
    };
  });
  await page.goto(`/o/${organization}/people`);
  await expect(page.locator('html[data-waiting]')).toBeAttached();
  const box = page.getByRole('searchbox', { name: t('app.people.search') });
  const searched = page.waitForRequest((request) => new URL(request.url()).searchParams.get('q') === 'Alice');
  await box.fill('Alice');
  await expect(box).toHaveValue('Alice');
  await searched;
  await expect(page.getByRole('table', { name: t('app.people.title') }).getByRole('link')).toHaveText(['Alice']);
});
