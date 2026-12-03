/**
 * The webhook inbox in the demo host (M3 spec §7, §9 D). The sample data points a webhook at the host's own
 * `/demo/inbox` just before Bob asks for his vacation, so the inbox page shows that request as a `booking.created`.
 * The host gives the webhook a new secret when it starts and keeps it in memory, to check each delivery's signature;
 * a message signed with another secret shows as not valid.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';

function delivery(page: Page, type: string, text: string): Locator {
  return page.getByRole('article').filter({ hasText: type }).filter({ hasText: text });
}

test("the inbox shows Bob's request as a booking.created with a valid signature", async ({ page }) => {
  await page.goto('/demo/inbox?locale=en');
  const request = delivery(page, 'booking.created', 'Skiing').first();
  await expect(request).toBeVisible({ timeout: 20_000 }); // the worker delivers it once the host runs
  await expect(request.getByText('Signature valid', { exact: true })).toBeVisible();
  await expect(request).toContainText('webhook-signature');
  await expect(request).toContainText('"status": "requested"');
});

test('a message signed with another secret shows as not valid', async ({ page }) => {
  await page.goto('/demo/inbox?locale=en');
  const forged = { id: crypto.randomUUID(), type: 'booking.forged', data: {} };
  const response = await page.request.post('/demo/inbox', {
    data: forged,
    headers: {
      'webhook-id': forged.id,
      'webhook-timestamp': String(Math.floor(Date.now() / 1000)),
      'webhook-signature': 'v1,c2lnbmVkIHdpdGggYW5vdGhlciBzZWNyZXQ=',
    },
  });
  expect(response.status()).toBe(204);
  const shown = delivery(page, 'booking.forged', forged.id);
  await expect(shown.getByText('Signature not valid', { exact: true })).toBeVisible({ timeout: 10_000 });
});
