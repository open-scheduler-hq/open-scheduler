/**
 * "Describe it" on Find & book (M10 spec §10, §1.4 item 4), in English on a desktop and in German on a phone, with the
 * support servers' AI stub as the organization's provider (as ai-booking.spec.ts sets it up). Equipment is in Berlin,
 * open all week, all day, without public holidays. A borrower describes the camera tomorrow from 14:00 to 16:00 for a
 * workshop: Find & book's own fields take that time, the booking dialog opens on the camera, the description its note,
 * and nothing is booked until the borrower presses Book. A description of the drone, which needs a qualification the
 * borrower doesn't have, opens nothing and says so; one naming no item writes its time and asks which item.
 */

import { type Api, addDays, asPerson, invite, llmAnswers, PEOPLE, type Person, person } from './api';
import { expectDay, expectNoWords } from './controls';
import { hasSheet, inFilters } from './equipment-find';
import { expect, test } from './fixtures';
import { pageOf, RUNS, said, tagOf, todayIn } from './products';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

const ZONE = 'Europe/Berlin';
const EQUIPMENT = 'products.equipment';
const STUB = (process.env.OS_APP_E2E_CONTROL ?? '').replace(/\/control$/, '/llm/v1');
const ALL_DAY = [{ start: '00:00', end: '24:00' }];
const WEEK = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, ALL_DAY]));

const WORDS = {
  en: {
    camera: 'Camera',
    drone: 'Drone',
    sentence: 'the camera tomorrow from 2 to 4 pm for the workshop',
    note: 'For the workshop',
    droneSentence: 'the drone tomorrow from 2 to 4 pm',
    noItemSentence: 'something the day after tomorrow from 10 to 11',
  },
  de: {
    camera: 'Kamera',
    drone: 'Drohne',
    sentence: 'die Kamera morgen von 14 bis 16 Uhr für den Workshop',
    note: 'Für den Workshop',
    droneSentence: 'die Drohne morgen von 14 bis 16 Uhr',
    noItemSentence: 'etwas übermorgen von 10 bis 11 Uhr',
  },
} as const;

/** The stub's answer: every key of the answer's schema, as the provider writes it (ai-booking.spec.ts). */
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

interface Shop {
  organization: string;
  loanType: string;
  camera: string;
  drone: string;
  borrower: Person;
}

/** Equipment with the instance's AI: a camera and a drone that needs a qualification, both loans; a borrower. */
async function shop(alice: Api, tag: string, language: Language, words: (typeof WORDS)[Language]): Promise<Shop> {
  const organization = (await alice.app<{ id: string }>('POST', '/organizations', { name: `Describe ${tag}` })).id;
  await alice.app('PATCH', '/organization', { country: 'DE', region: 'BY', time_zone: ZONE, language }, organization);
  await alice.app('POST', `/products/${EQUIPMENT}`, { answers: {} }, organization);
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  const equipment = await library<{
    workspace_id: string;
    categories: { resource_type_id: string; booking_type_id: string; preset: string }[];
  }>('GET', '/plugins/products/equipment');
  const { calendar_id } = await library<{ calendar_id: string }>('PUT', '/plugins/products/equipment/hours', {
    weeks: [{ days: WEEK }],
  });
  await library('PATCH', `/calendars/${calendar_id}`, { holidays: [] });
  const loan = equipment.categories.find((category) => category.preset === 'loan');
  if (!loan) throw new Error('Equipment has no loan category');
  const nodes = await library<{ id: string; parent_id: string | null; resource_id: string | null }[]>(
    'GET',
    `/workspaces/${equipment.workspace_id}/nodes`,
  );
  const site = nodes.find((node) => node.parent_id === null && node.resource_id === null);
  const item = async (name: string) =>
    (
      await library<{ id: string }>('POST', '/plugins/products/equipment/items', {
        category_id: loan.resource_type_id,
        name,
        parent_id: site?.id ?? null,
      })
    ).id;
  const camera = await item(words.camera);
  const drone = await item(words.drone);
  await library('PATCH', `/plugins/products/equipment/items/${drone}`, { qualification_required: true });
  await alice.app('PUT', '/instance/ai', { provider: 'openai_compatible', model: 'stub-model', base_url: STUB });
  await library('PUT', '/plugins/ai/settings', { mode: 'instance' });
  const borrower = person(`Bo-describe-${tag}`);
  await invite(alice, organization, borrower);
  return { organization, loanType: loan.booking_type_id, camera, drone, borrower };
}

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);

    test('Equipment: Describe it fills Find & book and its dialog, and books only when confirmed', async ({
      page,
      browser,
      baseURL,
    }, info) => {
      // The desktop's run is Chromium's; WebKit runs the phone (mobile-safari).
      test.skip(run.language === 'en' && info.project.name !== 'chromium', 'the desktop runs in Chromium');
      test.slow();
      const language: Language = run.language;
      const t = textsOf(language);
      const words = WORDS[language];
      const tag = tagOf(language, info);
      await signIn(page, PEOPLE.alice, t);
      const alice = await asPerson(page);
      const made = await shop(alice, tag, language, words);
      const tomorrow = addDays(todayIn(ZONE), 1);
      const borrower = await pageOf(browser, { ...run.use, baseURL }, made.borrower, t);
      const bookingsOf = async (item: string) =>
        (
          await alice.library<{ items: { id: string; start: string; end: string; description: string | null }[] }>(
            'GET',
            `/bookings?resource_id=${item}&from=${todayIn(ZONE)}T00:00:00Z&to=${addDays(tomorrow, 2)}T00:00:00Z`,
            undefined,
            made.organization,
          )
        ).items;
      const say = async (sentence: string) => {
        await borrower.getByLabel(t('app.equipment.find.describeLabel'), { exact: true }).fill(sentence);
        await borrower.getByRole('button', { name: t('app.bookIt.go'), exact: true }).click();
      };

      // The camera tomorrow from 14:00 to 16:00: Find & book's fields take the time, and the dialog opens filled in.
      await llmAnswers(page.request, [
        answer({
          booking_type: made.loanType,
          resources: [{ id: made.camera, amount: null }],
          start: `${tomorrow}T14:00`,
          end: `${tomorrow}T16:00`,
          description: words.note,
        }),
      ]);
      await borrower.goto(`/o/${made.organization}/equipment`);
      await say(words.sentence);
      const dialog = borrower.getByRole('dialog', { name: t('app.equipment.book.title', { name: words.camera }) });
      await expect(dialog).toBeVisible({ timeout: 30_000 });
      const field = (key: string) => borrower.getByLabel(t(key), { exact: true }).first();
      const takenOver = async () => {
        await expectDay(field('app.equipment.find.startDay'), tomorrow);
        await expectDay(field('app.equipment.find.startTime'), '14:00');
        await expectDay(field('app.equipment.find.endDay'), tomorrow);
        await expectDay(field('app.equipment.find.endTime'), '16:00');
      };
      // On a phone they are in a sheet, which opens once the dialog is gone.
      const phone = await hasSheet(borrower, t);
      if (!phone) await takenOver();
      await expect(dialog.getByLabel(t('app.equipment.book.note'), { exact: true })).toHaveValue(words.note);
      await expect(dialog.getByRole('status')).not.toContainText(t('app.equipment.book.checking').split('{')[0] ?? '');
      // Nothing is booked yet.
      expect(await bookingsOf(made.camera)).toEqual([]);
      await expectNoWords(borrower, /workspace|resource|arbeitsbereich|ressource/i);

      await dialog.getByRole('button', { name: t('app.equipment.book.submit'), exact: true }).click();
      await expect(said(borrower, t('app.equipment.find.booked', { name: words.camera }))).toBeVisible();
      await expect(dialog).toHaveCount(0);
      if (phone) await inFilters(borrower, t, takenOver);
      const booked = await bookingsOf(made.camera);
      expect(booked).toHaveLength(1);
      expect(new Date(booked[0]?.start ?? '').toLocaleString('en-GB', { timeZone: ZONE })).toContain('14:00:00');
      expect(new Date(booked[0]?.end ?? '').toLocaleString('en-GB', { timeZone: ZONE })).toContain('16:00:00');
      expect(booked[0]?.description).toBe(words.note);

      // The drone needs a qualification the borrower doesn't have: the AI isn't offered it, so an answer naming it
      // opens nothing, and the page says so in Equipment's words (not the plugin's, which speak of types).
      await llmAnswers(page.request, [
        answer({
          booking_type: made.loanType,
          resources: [{ id: made.drone, amount: null }],
          start: `${tomorrow}T14:00`,
          end: `${tomorrow}T16:00`,
        }),
      ]);
      await say(words.droneSentence);
      await expect(borrower.getByRole('alert')).toContainText(t('app.equipment.find.describeUnknown'), {
        timeout: 30_000,
      });
      await expect(borrower.getByRole('dialog')).toHaveCount(0);
      expect(await bookingsOf(made.drone)).toEqual([]);

      // An answer naming no item: its time is written into Find & book's fields, and the page asks which item.
      const later = addDays(tomorrow, 1);
      await llmAnswers(page.request, [
        answer({ booking_type: made.loanType, start: `${later}T10:00`, end: `${later}T11:00` }),
      ]);
      await say(words.noItemSentence);
      const which = t('app.equipment.find.describeNoItem');
      await expect(said(borrower, which)).toHaveText(which, { timeout: 30_000 });
      await inFilters(borrower, t, async () => {
        await expectDay(field('app.equipment.find.startDay'), later);
        await expectDay(field('app.equipment.find.startTime'), '10:00');
        await expectDay(field('app.equipment.find.endTime'), '11:00');
      });
      await expect(borrower.getByRole('dialog')).toHaveCount(0);
      await expect(borrower.getByRole('alert')).toHaveCount(0);
      expect(await bookingsOf(made.camera)).toHaveLength(1);
      await borrower.context().close();
    });
  });
}
