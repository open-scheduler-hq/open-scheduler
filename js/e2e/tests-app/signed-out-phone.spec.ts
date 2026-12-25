/**
 * The pages before signing in on the narrowest phone, 320 px, in German (M11 spec §3): the whole card is in sight,
 * nothing runs past the screen's edge, what is pressed is as high as a finger needs, and the switch between light and
 * dark stands at the top right.
 */
import { expect, test } from './fixtures';
import { textsOf } from './texts';

const t = textsOf('de');

test.use({ locale: 'de-DE', viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });

const PAGES = {
  '/sign-in': 'app.signIn.title',
  '/sign-in/second-factor': 'app.secondFactor.title',
  '/sign-in/link': 'app.link.title',
  '/forgot-password': 'app.forgot.title',
  '/reset-password#code=none': 'app.reset.title',
  '/verify-email': 'app.verify.title',
  '/invitation': 'app.invitation.title',
};

for (const [path, title] of Object.entries(PAGES)) {
  test(`${path} fits a phone of 320 px in German`, async ({ page }) => {
    await page.goto(path);
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(t(title));
    await expect(main.locator('[aria-busy="true"]')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    // Nothing reaches out of the card, and no button is smaller than a finger.
    const card = await main.boundingBox();
    const right = (card?.x ?? 0) + (card?.width ?? 0);
    for (const button of await main.getByRole('button').all()) {
      const box = await button.boundingBox();
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(right);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    const mode = await page
      .getByRole('banner')
      .getByRole('button', { name: new RegExp(`^${t('app.mode.label')}: `) })
      .boundingBox();
    expect(mode?.y ?? 640).toBeLessThan(card?.y ?? 0); // above the card
    expect((mode?.x ?? 0) + (mode?.width ?? 0)).toBeGreaterThan(280); // and at the right
  });
}
