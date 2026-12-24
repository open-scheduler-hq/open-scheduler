/**
 * An overdue loan, one loan from end to end (M10 spec §1.4 item 4, §12 "check out from the QR page → overdue → return
 * with a problem → out of service"), in English on a desktop and in German on a phone. Equipment is open every day,
 * all day, without public holidays, in a zone where it is day now. The loan is made through the API in the past (as
 * handover.spec.ts does): a projector lent to the borrower since two hours ago, ending in under two minutes. The desk
 * opens the projector's own page, the address its QR code holds, and presses Check out; the loan isn't back when it
 * ends, and Today at the desk lists it as overdue; the desk takes it back with a problem and out of service, and the
 * projector's page then says it is out of service, with the desk's note.
 *
 * No clock moves in the app's runs, so the loan's category books in one-minute steps (an admin's setting, made through
 * the API; Settings offers five minutes and more): the loan can end a minute after it is made, and the run waits for
 * that.
 */
import { type Api, asPerson, invite, PEOPLE, type Person, person } from './api';
import { expectNoWords } from './controls';
import { expect, test } from './fixtures';
import { giveRole, lead, pageOf, RUNS, tagOf } from './products';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

const EQUIPMENT = 'products.equipment';
const ALL_DAY = [{ start: '00:00', end: '24:00' }];
const WEEK = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, ALL_DAY]));
const ZONES = ['Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo'];
const MINUTE = 60_000;

const WORDS = {
  en: { item: 'Projector P1', problem: 'The lamp flickers.', note: 'Lamp to be replaced.' },
  de: { item: 'Beamer B1', problem: 'Die Lampe flackert.', note: 'Lampe muss getauscht werden.' },
} as const;

/** The engine's words, which Equipment's pages never say (M10 spec §9); "booking" is Equipment's own. */
const ENGINE = /workspace|resource|arbeitsbereich|ressource|buchungstyp|buchungsart/i;

/** Minutes since midnight now, in `zone`. */
function minutesIn(zone: string): number {
  const [hour = 0, minute = 0] = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(new Date())
    .split(':')
    .map(Number);
  return hour * 60 + minute;
}

/** The first of `ZONES` where it is day now (06:00–21:00), so that the loan's two hours are on one day there. */
function dayZone(): string {
  const found = ZONES.find((zone) => minutesIn(zone) >= 6 * 60 && minutesIn(zone) < 21 * 60);
  if (!found) throw new Error('it is night everywhere');
  return found;
}

interface Shop {
  organization: string;
  loanType: string;
  item: string;
  desk: Person;
  borrower: Person;
  borrowerId: string;
}

/** Equipment open all day every day, a projector of the loan category at its site, a desk worker and a borrower. */
async function shop(alice: Api, tag: string, language: Language, name: string): Promise<Shop> {
  const organization = (await alice.app<{ id: string }>('POST', '/organizations', { name: `Overdue ${tag}` })).id;
  await alice.app(
    'PATCH',
    '/organization',
    { country: 'DE', region: 'BY', time_zone: dayZone(), language },
    organization,
  );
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
  const made = await library<{ id: string }>('POST', '/plugins/products/equipment/items', {
    category_id: loan.resource_type_id,
    name,
    parent_id: site?.id ?? null,
  });
  // The loan category's step: one minute (see above).
  await library('PATCH', `/booking-types/${loan.booking_type_id}`, { minute_step: 1 });

  const desk = person(`Desk-overdue-${tag}`);
  const borrower = person(`Ben-overdue-${tag}`);
  const deskId = await invite(alice, organization, desk);
  const borrowerId = await invite(alice, organization, borrower);
  await giveRole(alice, organization, EQUIPMENT, 'desk', deskId, equipment.workspace_id);
  return { organization, loanType: loan.booking_type_id, item: made.id, desk, borrower, borrowerId };
}

interface Loan {
  id: string;
  status: string;
  end: string;
  checked_out_by?: string | null;
  returned_by?: string | null;
}

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);

    test('Equipment: a loan made in the past, checked out on its QR page, overdue at the desk, back broken', async ({
      page,
      browser,
      baseURL,
    }, info) => {
      // The desktop's run is Chromium's; WebKit runs the phone (mobile-safari).
      test.skip(run.language === 'en' && info.project.name !== 'chromium', 'the desktop runs in Chromium');
      test.setTimeout(240_000);
      const language: Language = run.language;
      const t = textsOf(language);
      const words = WORDS[language];
      const tag = tagOf(language, info);
      await signIn(page, PEOPLE.alice, t);
      const alice = await asPerson(page);
      const made = await shop(alice, tag, language, words.item);
      const base = `/o/${made.organization}`;
      const desk = await pageOf(browser, { ...run.use, baseURL }, made.desk, t);
      const speaksEquipment = () => expectNoWords(desk, ENGINE);

      // The loan, through the API: since two hours ago, ending at the first full minute 40 seconds from now.
      const now = Date.now();
      const start = new Date(Math.floor((now - 2 * 60 * MINUTE) / MINUTE) * MINUTE).toISOString();
      const end = new Date(Math.ceil((now + 40_000) / MINUTE) * MINUTE).toISOString();
      const loan = await alice.library<Loan>(
        'POST',
        '/bookings',
        {
          booking_type_id: made.loanType,
          start,
          end,
          booked_for: made.borrowerId,
          resources: [{ resource_id: made.item, amount: 1 }],
        },
        made.organization,
      );
      expect(loan.status).toBe('confirmed');

      // The desk opens the projector's page, as its QR code does, and checks the loan out there.
      await desk.goto(`${base}/r/${made.item}`);
      await expect(desk.getByRole('heading', { level: 1 })).toHaveText(words.item);
      const handOver = desk.getByRole('list', { name: t('app.equipment.item.handOver'), exact: true });
      const toHandOver = handOver
        .getByRole('listitem')
        .filter({ hasText: t('app.equipment.desk.for', { name: made.borrower.name }) });
      await expect(toHandOver).toHaveCount(1);
      await speaksEquipment();
      await toHandOver.getByRole('button', { name: t('app.handover.checkOut'), exact: true }).click();
      const onLoan = desk
        .getByRole('list', { name: t('app.equipment.item.onLoan'), exact: true })
        .getByRole('listitem')
        .filter({ hasText: t('app.equipment.desk.for', { name: made.borrower.name }) });
      await expect(onLoan).toContainText(lead(t, 'app.equipment.desk.dueAt'));
      await expect(desk.getByText(t('app.equipment.item.noHandOver'))).toBeVisible();
      const out = await alice.library<Loan>('GET', `/bookings/${loan.id}`, undefined, made.organization);
      expect(out.checked_out_by).toBeTruthy();

      // It isn't back when it ends: Today at the desk lists it as overdue.
      await desk.waitForTimeout(Math.max(0, Date.parse(end) - Date.now()) + 1_000);
      await desk.goto(`${base}/equipment/desk`);
      const overdue = desk
        .getByRole('region', { name: t('app.equipment.desk.overdue'), exact: true })
        .getByRole('listitem')
        .filter({ has: desk.getByRole('link', { name: words.item, exact: true }) });
      await expect(overdue).toContainText(lead(t, 'app.equipment.desk.overdueSince'));
      await expect(overdue).toContainText(t('app.equipment.desk.for', { name: made.borrower.name }));
      await speaksEquipment();

      // It comes back with a problem, and out of service.
      await overdue.getByRole('button', { name: t('app.handover.return'), exact: true }).click();
      await expect(overdue.getByLabel(t('app.equipment.return.release'))).toHaveCount(0); // late: nothing to give back
      await overdue.getByLabel(t('app.equipment.return.problem')).fill(words.problem);
      await overdue.getByLabel(t('app.equipment.return.outOfService')).check();
      await overdue.getByLabel(t('app.equipment.return.outageNote')).fill(words.note);
      await overdue.getByRole('button', { name: t('app.equipment.return.confirm'), exact: true }).click();
      await expect(overdue).toHaveCount(0);
      await expect(desk.getByRole('region', { name: t('app.equipment.desk.overdue'), exact: true })).toContainText(
        t('app.equipment.desk.noOverdue'),
      );
      const outOfService = desk
        .getByRole('region', { name: t('app.equipment.desk.outOfService'), exact: true })
        .getByRole('listitem')
        .filter({ has: desk.getByRole('link', { name: words.item, exact: true }) });
      await expect(outOfService).toContainText(words.note);
      await expect(outOfService).not.toContainText(words.problem);
      await expect(desk.getByRole('alert')).toHaveCount(0);

      // The projector's page says so, with the desk's note; nothing of it is on loan.
      await desk.goto(`${base}/r/${made.item}`);
      await expect(desk.locator('.equipment-out-of-service')).toContainText(words.note);
      await expect(desk.getByText(t('app.equipment.item.noneOnLoan'))).toBeVisible();
      await speaksEquipment();
      const back = await alice.library<Loan>('GET', `/bookings/${loan.id}`, undefined, made.organization);
      expect(back.returned_by).toBeTruthy();
      expect(back.end).toBe(end.replace('.000Z', 'Z'));
      await desk.context().close();
    });
  });
}
