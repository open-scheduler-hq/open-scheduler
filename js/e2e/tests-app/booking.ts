/** Booking through the workspace page's "New booking" (part F's organizations spec; part G's admin spec). */
import type { Page } from '@playwright/test';
import { expect } from './fixtures';
import { textsOf } from './texts';

const t = textsOf('en');
export const ORGANIZATION_HEADER = 'x-open-scheduler-organization';

export interface Booking {
  id: string;
  status: string;
  workspace_id: string;
}

/**
 * Books today on `name`'s row through "New booking" on `page`'s workspace page; answers the booking and the
 * request's organization.
 */
export async function bookToday(
  page: Page,
  name: string,
): Promise<{ booking: Booking; organization: string | undefined }> {
  await page.getByRole('button', { name: t('app.workspace.newBooking'), exact: true }).click();
  const form = page.getByRole('dialog').locator('os-booking-form');
  await expect(form.locator('h2')).toHaveText(t('ui.form.new_title'));
  await form
    .locator('.osf-option')
    .filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) })
    .locator('input')
    .check();
  const written = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/bookings' &&
      !new URL(response.url()).searchParams.has('dry_run'),
  );
  await form.locator('[name="save"]').click();
  const response = await written;
  expect(response.status(), await response.text()).toBe(201);
  return {
    booking: (await response.json()) as Booking,
    organization: (await response.request().allHeaders())[ORGANIZATION_HEADER],
  };
}
