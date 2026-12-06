/**
 * The Django and Flask examples' page at `/` (part C plan, decision 9), in each example (playwright.examples.config.ts
 * starts both): it puts `<os-timeline>` and `<os-booking-form>` on the first workspace, says so when there is none,
 * goes to the login page, once, when the API answers 401, and gives a fresh form after Close.
 */
import { expect, type Page, type Route, test } from '@playwright/test';

/** The password `seed` gave both users (playwright.examples.config.ts). */
const PASSWORD = process.env.OS_EX_PASSWORD ?? '';

/** Through the example's own login page, as a browser does: `/` sends a signed-out browser there. */
async function signIn(page: Page, user = 'bob'): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(/^Signed in as /)).toBeVisible();
}

/** The document requests for the login page from now on: each is one trip to it. */
function tripsToTheLogin(page: Page): string[] {
  const trips: string[] = [];
  page.on('request', (request) => {
    if (request.isNavigationRequest() && /\/login\/?$/.test(new URL(request.url()).pathname)) {
      trips.push(request.url());
    }
  });
  return trips;
}

/** The API's answer when the session has ended. */
function unauthorized(route: Route): Promise<void> {
  return route.fulfill({
    status: 401,
    contentType: 'application/problem+json',
    json: { status: 401, title: 'Unauthorized' },
  });
}

test.beforeEach(async ({ context }) => {
  await context.clearCookies();
});

test('signed in, the page shows the timeline and the booking form on the first workspace', async ({ page }) => {
  await signIn(page);
  await expect(page.locator('os-timeline')).toHaveCount(1);
  await expect(page.locator('os-timeline')).toHaveAttribute('workspace', /.+/);
  await expect(page.locator('os-booking-form button[name="close"]')).toBeVisible();
  await expect(page.locator('#message')).toBeHidden();
});

test('without a workspace the page says how to make one', async ({ page }) => {
  await page.route('**/scheduler/v1/workspaces', (route) => route.fulfill({ json: { items: [] } }));
  await signIn(page);
  await expect(page.locator('#message')).toContainText('There is no workspace yet: run "uv run ');
  await expect(page.locator('#message')).toContainText(' seed"');
  await expect(page.locator('os-timeline')).toHaveCount(0);
  await expect(page.locator('#booking')).toBeHidden();
});

test('a 401 for the workspaces sends the browser to the login page', async ({ page }) => {
  await signIn(page);
  await page.route('**/scheduler/v1/workspaces', unauthorized);
  const trips = tripsToTheLogin(page);
  await page.goto('/');
  await expect(page.getByLabel('Password')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('next')).toBe('/');
  await page.waitForTimeout(1000); // time for a second trip, which must not come
  expect(trips).toHaveLength(1);
});

test('a 401 from the timeline and the form sends the browser to the login page, once', async ({ page }) => {
  await signIn(page);
  // The list of workspaces still answers; everything the elements ask about the workspace answers 401.
  await page.route('**/scheduler/v1/workspaces/**', unauthorized);
  const trips = tripsToTheLogin(page);
  await page.goto('/');
  await expect(page.getByLabel('Password')).toBeVisible();
  await page.waitForTimeout(1000); // time for a second trip, which must not come
  expect(trips).toHaveLength(1);
});

test('Close gives a fresh booking form', async ({ page }) => {
  await signIn(page);
  const form = page.locator('os-booking-form');
  await expect(form.locator('button[name="close"]')).toBeVisible();
  await form.evaluate((element) => element.setAttribute('data-closed', ''));
  await form.locator('button[name="close"]').click();
  await expect(page.locator('os-booking-form[data-closed]')).toHaveCount(0);
  await expect(page.locator('os-booking-form')).toHaveCount(1);
  await expect(page.locator('os-booking-form button[name="close"]')).toBeVisible();
});
