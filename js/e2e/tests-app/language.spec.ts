/**
 * The page's language comes as a script of its own (js/app-web/src/i18n/texts.ts). A German account in an English
 * browser: the page waits for the German texts rather than show English first; a language that can't be fetched leaves
 * a page that says so, never a blank one, and "Try again" brings it. A language changed in the settings changes the
 * page at once, and one that can't come then leaves the page as it was, with a line that says so.
 */
import type { Page } from '@playwright/test';
import { asPerson, invite, PEOPLE, person, readSeed, signedIn } from './api';
import { choose } from './controls';
import { expect, test } from './fixtures';
import { signIn } from './session';
import { textsOf } from './texts';

const [en, de] = [textsOf('en'), textsOf('de')];
const GERMAN = /\/assets\/de-[^/]*\.js$/;
const ENGLISH = /\/assets\/en-[^/]*\.js$/;

const title = (page: Page) => page.getByRole('heading', { level: 1 });

/** A person of this test's own, whose account is in German. */
async function germanPerson(name: string) {
  const who = person(name);
  const alice = await signedIn(PEOPLE.alice);
  await invite(alice, readSeed().organization, who);
  await alice.request.dispose();
  const api = await signedIn(who);
  await api.app('PATCH', '/me', { locale: 'de' });
  await api.request.dispose();
  return who;
}

test('a German account in an English browser never reads English first', async ({ page }, info) => {
  const who = await germanPerson(`Lea-${info.project.name}${info.retry}-${info.repeatEachIndex}`);
  await signIn(page, who, en);
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');

  let arrive = () => {};
  const held = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await page.route(GERMAN, async (route) => {
    await held;
    await route.continue();
  });
  // Every heading the page ever has, from its first moment on.
  await page.addInitScript(() => {
    const seen = new Set<string>();
    Object.assign(window, { __osTitles: seen });
    new MutationObserver(() => {
      const heading = document.querySelector('h1')?.textContent;
      if (heading) seen.add(heading);
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  const asked = page.waitForRequest(GERMAN);
  await page.goto('/settings/profile', { waitUntil: 'commit' });
  await asked;
  await expect(page.locator('main [aria-busy="true"]')).toBeVisible();
  await expect(title(page)).toHaveCount(0);
  arrive();
  await expect(title(page)).toHaveText(de('app.settings.profile'));
  const seen = await page.evaluate(() => [...(window as unknown as { __osTitles: Set<string> }).__osTitles]);
  expect(seen).toEqual([de('app.settings.profile')]);
});

test('a language that can’t be fetched leaves a page that says so, and "Try again" brings it', async ({ page }) => {
  let missing = true;
  await page.route(ENGLISH, (route) => (missing ? route.abort() : route.continue()));
  await page.goto('/sign-in');
  await expect(title(page)).toHaveText(en('app.notLoaded.title'));
  await expect(page.getByRole('alert')).toHaveText(en('app.notLoaded.text'));
  missing = false;
  await page.getByRole('button', { name: en('app.retry'), exact: true }).click();
  await expect(title(page)).toHaveText(en('app.signIn.title'));
});

test('a language chosen in the settings changes the page, or leaves it as it was and says so', async ({
  page,
}, info) => {
  const who = await germanPerson(`Max-${info.project.name}${info.retry}-${info.repeatEachIndex}`);
  await signIn(page, who, en);
  let missing = true;
  // The browser's language was here for signing in: only a page loaded anew asks for it again.
  await page.goto('/settings/profile');
  await expect(title(page)).toHaveText(de('app.settings.profile'));
  await page.route(ENGLISH, (route) => (missing ? route.abort() : route.continue()));
  await page.reload();
  await expect(title(page)).toHaveText(de('app.settings.profile'));

  await choose(page.getByLabel(de('app.profile.language'), { exact: true }), { value: 'en' });
  await page.getByRole('button', { name: de('app.save'), exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: de('app.notLoaded.language') })).toBeVisible();
  await expect(title(page)).toHaveText(de('app.settings.profile'));
  missing = false;
  await page.getByRole('button', { name: de('app.retry'), exact: true }).click();
  await expect(title(page)).toHaveText(en('app.settings.profile'));
  expect((await (await asPerson(page)).app<{ locale: string }>('GET', '/me')).locale).toBe('en');
});
