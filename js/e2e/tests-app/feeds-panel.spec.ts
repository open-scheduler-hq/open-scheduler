/**
 * The calendar-feeds settings panel on a phone, in German: its facts read apart, its buttons are the app's
 * touch size, nothing runs wider than the screen, and the keyboard keeps its place through "New address".
 */
import { PEOPLE, readSeed, signedIn } from './api';
import { expect, test } from './fixtures';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('de');

test.use({ locale: 'de-DE', viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });

test('the calendar feeds panel reads apart, fits a phone, and keeps the keyboard in place', async ({ page }) => {
  const seed = readSeed();
  const alice = await signedIn(PEOPLE.alice);
  // Named by browser and try: they share one installation. It has what she entered for others too, the longest facts.
  const name = `Mein Kalender mit einem ziemlich langen Namen ${test.info().project.name} ${test.info().retry + 1}`;
  await alice.library('POST', '/plugins/ics/feeds', { name }, seed.organization);

  await signIn(
    page,
    PEOPLE.alice,
    t,
    `/sign-in?next=${encodeURIComponent(`/o/${seed.organization}/settings/panels/ics.feeds`)}`,
  );
  const panel = page.locator('.settings-panel');
  const row = panel.locator('li.os-ics-feed').filter({ hasText: name });
  await expect(row).toBeVisible();
  // The settings' sections are one line on a phone: the open one is in sight, though it comes last, with its plugin.
  const sections = page.getByRole('navigation', { name: t('app.settings.title') });
  await expect(sections.getByRole('link', { name: t('ui.ics.feeds_title'), exact: true })).toBeInViewport({ ratio: 1 });
  await expect(row.locator('.os-ics-feed-meta')).toContainText(
    `${t('ui.ics.feeds_entered')} · ${t('ui.ics.feeds_busy')}`,
  );

  const rotate = row.getByRole('button', { name: t('ui.ics.rotate'), exact: true });
  for (const button of [rotate, row.getByRole('button', { name: t('ui.ics.delete'), exact: true })]) {
    expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  await rotate.focus();
  await page.keyboard.press('Enter');
  await expect(row.getByRole('button', { name: t('ui.ics.rotate_confirm') })).toBeFocused();
  await page.keyboard.press('Enter');
  const address = row.getByRole('textbox', { name: t('ui.ics.address') });
  await expect(address).toBeFocused();
  // Safari on an iPhone zooms the page into a field with smaller text.
  expect(await address.evaluate((input) => Number.parseFloat(getComputedStyle(input).fontSize))).toBeGreaterThanOrEqual(
    16,
  );
  const field = await address.boundingBox();
  const label = await row.locator('label').evaluate((element) => {
    const text = element.firstChild;
    const range = document.createRange();
    if (text) range.selectNodeContents(text);
    return range.getBoundingClientRect().bottom;
  });
  expect(field?.y ?? 0).toBeGreaterThan(label); // the address sits below its label, not against it
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});
