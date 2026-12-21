/**
 * The products in the shell (M10 spec §2.4, §2.5, §8.2), on the e2e plugin's two products (tests/e2e_products.py):
 * Alice tries the sample company from Admin → Products, which adds both; its pages are in the sidebar (on a phone, the
 * bar at the bottom), the switcher goes to the board, whose page is the plugin's own element; a member sees neither
 * Products, Advanced nor the page for the workspace's administrators, which is the not-found page at its address. The
 * sample company is the installation's one: the browser that comes second opens it instead.
 */
import type { Page } from '@playwright/test';
import { invite, PEOPLE, person, readSeed, signedIn } from './api';
import { expect, test } from './fixtures';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');

/** The sidebar, or on a phone the bar at the bottom: both are the "Navigation". */
const pages = (page: Page) => page.getByRole('navigation', { name: t('app.nav.label') });

async function openSample(page: Page): Promise<string> {
  await page.goto(`/o/${readSeed().organization}/admin/products`);
  const panel = page.getByRole('region', { name: t('app.sample.title') });
  const tryIt = panel.getByRole('button', { name: t('app.sample.try') });
  const open = panel.getByRole('link', { name: t('app.sample.open') });
  await expect(tryIt.or(open)).toBeVisible();
  await ((await tryIt.isVisible()) ? tryIt : open).click();
  // The landing opens a product: the one used last, else the first by id (Equipment & rooms, then Leave).
  await expect(page).toHaveURL(/\/o\/[^/]+\/(p\/shelf\.(board|desk)|equipment|leave)$/, { timeout: 30_000 });
  return decodeURIComponent(new URL(page.url()).pathname.split('/')[2] ?? '');
}

test('the sample company’s products: their pages, the switcher, an element page and a member’s view', async ({
  page,
  browser,
}) => {
  await signIn(page, PEOPLE.alice, t);
  const sample = await openSample(page);
  const narrow = (page.viewportSize()?.width ?? 1400) < 600;
  await page.goto(`/o/${sample}/p/shelf.desk`);

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Desks');
  const nav = pages(page);
  for (const name of ['Desks', 'Book a desk', 'Keep the desks']) {
    await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
  }
  if (!narrow) {
    for (const name of [t('app.nav.products'), t('app.nav.advanced'), t('app.nav.organizationAdmin')]) {
      await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
    }
  }
  await nav.getByRole('link', { name: 'Book a desk', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/o/${sample}/p/shelf\\.desk/book$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Book a desk');

  // The board: the plugin's own element draws its page.
  if (narrow) {
    await page.goto(`/o/${sample}/p/shelf.board`);
  } else {
    await page.getByRole('button', { name: t('app.nav.switchProduct', { product: 'Desks' }) }).click();
    await page.getByRole('link', { name: 'Board', exact: true }).click();
  }
  await expect(page).toHaveURL(new RegExp(`/o/${sample}/p/shelf\\.board$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Board');
  await expect(page.getByText('The board, drawn by the plugin.')).toBeVisible();

  // The product's workspace address goes to its page; the organization's page to the product used last.
  await page.goto(`/o/${sample}`);
  await expect(page).toHaveURL(new RegExp(`/o/${sample}/p/shelf\\.board$`));

  // A member: the pages everyone with the product has, and nothing of the admins'.
  const alice = await signedIn(PEOPLE.alice);
  const { project, retry } = test.info();
  const member = person(`Yuki${project.name.replace(/[^a-z]/gi, '')}${retry + 1}`);
  const memberId = await invite(alice, sample, member);
  // A member of the desks' workspace: the product's pages are theirs to see (its own roles come with B–E's products).
  const products = await alice.app<{ id: string; workspace_id: string | null }[]>(
    'GET',
    '/products',
    undefined,
    sample,
  );
  const desks = products.find((item) => item.id === 'shelf.desk')?.workspace_id;
  if (!desks) throw new Error('the sample company has no desks');
  const roles = await alice.library<{ id: string; preset: string | null }[]>(
    'POST',
    '/roles/presets',
    undefined,
    sample,
  );
  const role = roles.find((item) => item.preset === 'member');
  if (!role) throw new Error('no member preset');
  await alice.library(
    'POST',
    '/role-assignments',
    { role_id: role.id, principal: { kind: 'user', id: memberId }, workspace_id: desks },
    sample,
  );
  const context = await browser.newContext({ locale: 'en-US', viewport: page.viewportSize() ?? undefined });
  const theirs = await context.newPage();
  await signIn(theirs, member, t);
  await theirs.goto(`/o/${sample}/p/shelf.desk`);
  await expect(theirs.getByRole('heading', { level: 1 })).toHaveText('Desks');
  const their = pages(theirs);
  await expect(their.getByRole('link', { name: 'Book a desk', exact: true })).toBeVisible();
  await expect(their.getByRole('link', { name: 'Keep the desks', exact: true })).toHaveCount(0);
  await expect(their.getByRole('link', { name: t('app.nav.advanced'), exact: true })).toHaveCount(0);
  await expect(their.getByRole('link', { name: t('app.nav.products'), exact: true })).toHaveCount(0);
  await theirs.goto(`/o/${sample}/p/shelf.desk/keep`);
  await expect(theirs.getByRole('heading', { level: 1 })).toHaveText(t('app.notFound.title'));
  await context.close();
});
