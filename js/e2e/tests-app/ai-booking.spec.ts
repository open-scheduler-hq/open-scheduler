/**
 * Booking from a sentence in the browser (M9 spec §4, done when 10 and 11). The organization
 * uses the instance's provider, the support servers' OpenAI-compatible stub, which answers from a queue: answers built
 * from the live ids, every key of the answer's schema present. Alice types a sentence on her team's page; the booking
 * form opens filled in, with a line saying what it is; Save books it. A weekly answer saves a series; a question
 * shows its choices.
 */
import type { Page } from '@playwright/test';
import { asPerson, llmAnswers, PEOPLE, readSeed, seedWorkspace } from './api';
import { expect, test } from './fixtures';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
const STUB = (process.env.OS_APP_E2E_CONTROL ?? '').replace(/\/control$/, '/llm/v1');
// Alice's row is shared by her workspaces, so each run takes its own days in February of the year after next, and a
// retry the year after that (it doesn't conflict with what the first try saved): the other specs book in the coming
// weeks, which may be next year's.
const YEAR = new Date().getUTCFullYear() + 2;
const DAY = 1 + (Math.floor(Date.now() / 1000) % 24);
const day = (n: number, year = YEAR) => `${year}-02-${String(n).padStart(2, '0')}`;

function answer(changes: Record<string, unknown>) {
  return {
    booking_type: null,
    resources: [],
    start: null,
    end: null,
    start_half: null,
    end_half: null,
    repeat: null,
    tentative: false,
    description: null,
    question: null,
    choices: [],
    ...changes,
  };
}

async function setUp(page: Page, project: string) {
  const organization = readSeed().organization;
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  await alice.app('PUT', '/instance/ai', { provider: 'openai_compatible', model: 'stub-model', base_url: STUB });
  await alice.library('PUT', '/plugins/ai/settings', { mode: 'instance' }, organization);
  const seeded = await seedWorkspace(alice, organization, project, null, { approval: 'none' });
  return { alice, organization, seeded };
}

async function say(page: Page, text: string) {
  await page.getByLabel(t('app.bookIt.label'), { exact: true }).fill(text);
  await page.getByRole('button', { name: t('app.bookIt.go'), exact: true }).click();
}

function saved(page: Page, path: string) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === path &&
      !new URL(response.url()).searchParams.has('dry_run'),
  );
}

test.describe.configure({ mode: 'serial' });

test('Alice types her days off, reads the line, and saves the booking the form opened with', async ({ page }, info) => {
  test.slow();
  const year = YEAR + info.retry;
  const { seeded, organization } = await setUp(page, `AI ${Date.now()}`);
  await llmAnswers(page.request, [
    answer({ booking_type: seeded.vacation, start: day(DAY, year), end: day(DAY + 2, year) }),
  ]);
  await page.goto(`/o/${organization}/w/${seeded.workspace.id}`);
  await say(page, `I'm off Feb ${DAY} – Feb ${DAY + 2} ${year}`);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(new RegExp(`^Vacation for .+, February ${DAY} – February ${DAY + 2}$`))).toBeVisible({
    timeout: 30_000,
  });
  const form = dialog.locator('os-booking-form');
  const written = saved(page, '/api/v1/bookings');
  await form.locator('[name="save"]').click();
  const response = await written;
  expect(response.status(), await response.text()).toBe(201);
  const booking = (await response.json()) as { start: string; end: string; resources: { resource_id: string }[] };
  expect([booking.start, booking.end]).toEqual([`${day(DAY, year)}T00:00:00Z`, `${day(DAY + 3, year)}T00:00:00Z`]);
  expect(booking.resources.map((r) => r.resource_id)).toEqual([seeded.resources.alice]);
});

test('a weekly answer opens the form repeating, and Save makes the series', async ({ page }) => {
  test.slow();
  const { alice, seeded, organization } = await setUp(page, `AI weekly ${Date.now()}`);
  const desk = await alice.library<{ id: string }>(
    'POST',
    '/booking-types',
    { workspace_id: seeded.workspace.id, name: 'Desk time', granularity: 'minute', minute_step: 30, color: '#16a34a' },
    organization,
  );
  const weekly = { freq: 'weekly', interval: 1, by_day: ['TU'], month_day: null, until: null, count: 3 };
  await llmAnswers(page.request, [
    answer({ booking_type: desk.id, start: `${YEAR}-03-01T09:00`, end: `${YEAR}-03-01T11:00`, repeat: weekly }),
  ]);
  await page.goto(`/o/${organization}/w/${seeded.workspace.id}`);
  await say(page, 'my desk every Tuesday 9–11, three times');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/^Desk time for .+, repeats$/)).toBeVisible({ timeout: 30_000 });
  const form = dialog.locator('os-booking-form');
  await expect(form.locator('select[name="repeat"]')).toHaveValue('weekly');
  const written = saved(page, '/api/v1/series');
  await form.locator('[name="save"]').click();
  const response = await written;
  expect(response.status(), await response.text()).toBe(201);
  const series = (await response.json()) as { rule: string; bookings: unknown[] };
  expect(series.rule).toBe('FREQ=WEEKLY;COUNT=3;BYDAY=TU');
  expect(series.bookings).toHaveLength(3);
});

test('a question shows its choices', async ({ page }) => {
  test.slow();
  const { seeded, organization } = await setUp(page, `AI question ${Date.now()}`);
  const choices = [
    { label: 'Morning', text: 'the morning' },
    { label: 'Afternoon', text: 'the afternoon' },
  ];
  await llmAnswers(page.request, [answer({ question: 'Which half of the day?', choices })]);
  await page.goto(`/o/${organization}/w/${seeded.workspace.id}`);
  await say(page, 'half a day off on Friday');
  await expect(page.getByText('Which half of the day?')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Afternoon', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
