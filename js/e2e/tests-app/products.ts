/**
 * What the products' end-to-end runs share (M10 spec §12): the two runs (English on a desktop, German on a phone),
 * another person's browser, a new organization in Germany, the products' roles, and the texts `textsOf` doesn't fill.
 */
import type { Browser, BrowserContextOptions, Locator, Page } from '@playwright/test';
import { type Api, addDays, every, mondayIn, PEOPLE, type Person, signedIn } from './api';
import { watch } from './fixtures';
import { signIn } from './session';
import type { Language, textsOf } from './texts';

export type T = ReturnType<typeof textsOf>;

/** Each spec's two runs: Chromium runs both, WebKit (mobile-safari) the phone's. */
export const RUNS = [
  {
    title: 'in English on a desktop',
    language: 'en',
    use: { locale: 'en-US', viewport: { width: 1400, height: 800 }, hasTouch: false, isMobile: false },
  },
  {
    title: 'in German on a phone',
    language: 'de',
    use: { locale: 'de-DE', viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true },
  },
] as const;

/** A run's tag, unique per browser, try and repetition: the runs share one installation. */
export function tagOf(language: Language, info: { project: { name: string }; retry: number; repeatEachIndex: number }) {
  return `${language}-${info.project.name}${info.retry}-${info.repeatEachIndex}`;
}

/** Another person's browser with the page's screen and language, signed in. */
export async function pageOf(browser: Browser, options: BrowserContextOptions, who: Person, t: T): Promise<Page> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await watch(page);
  await signIn(page, who, t);
  return page;
}

/** A new organization of Alice's in Germany (Bavaria), in `language` and `zone`. */
export async function germanOrganization(alice: Api, name: string, language: Language, zone: string): Promise<string> {
  const { id } = await alice.app<{ id: string }>('POST', '/organizations', { name });
  await alice.app('PATCH', '/organization', { country: 'DE', region: 'BY', time_zone: zone, language }, id);
  return id;
}

/** A new organization called `name` with Leave, in `language`, in which Alice is a person. */
export async function leaveOrganization(name: string, language: Language = 'en'): Promise<string> {
  const alice: Api = await signedIn(PEOPLE.alice);
  const organization = await germanOrganization(alice, name, language, 'Europe/Berlin');
  await alice.app('POST', '/products/products.leave', { answers: {} }, organization);
  const person = await alice.library<{ id: string }>(
    'POST',
    '/plugins/products/people',
    { name: 'Alice', fields: { joined: '2020-01-01' } },
    organization,
  );
  await alice.library('POST', `/plugins/products/people/${person.id}/link`, { user_id: alice.userId }, organization);
  await alice.request.dispose();
  return organization;
}

/** Gives `userId` a product's role (`key`: `hr`, `desk`, …) in its workspace and, when it has one, in the organization. */
export async function giveRole(
  alice: Api,
  organization: string,
  product: string,
  key: string,
  userId: string,
  workspace: string,
): Promise<void> {
  const roles = await every<{ id: string; external_id: string | null }>(alice, '/roles?limit=100', organization);
  for (const [external, scope] of [
    [`product:${product}:${key}`, workspace],
    [`product:${product}:${key}:organization`, null],
  ] as const) {
    const role = roles.find((found) => found.external_id === external);
    if (!role) {
      if (scope === null) continue; // a role without an organization's part
      throw new Error(`no role ${external}`);
    }
    await alice.library(
      'POST',
      '/role-assignments',
      { role_id: role.id, principal: { kind: 'user', id: userId }, workspace_id: scope },
      organization,
    );
  }
}

/** A product's workspace in `organization`. */
export async function productWorkspace(alice: Api, organization: string, product: string): Promise<string> {
  const products = await alice.app<{ id: string; workspace_id: string | null }[]>(
    'GET',
    '/products',
    undefined,
    organization,
  );
  const found = products.find((item) => item.id === product)?.workspace_id;
  if (!found) throw new Error(`${organization} has no ${product}`);
  return found;
}

/** A message with its `{name}` and `{name, number}` placeholders filled, which `textsOf` leaves as they are. */
export function filled(message: string, values: Record<string, string | number>): string {
  return message.replace(/\{(\w+)(?:, number)?\}/g, (all, name: string) =>
    name in values ? String(values[name]) : all,
  );
}

/** A message's text up to its first placeholder: what a test can match of an ICU message `textsOf` doesn't fill. */
export const lead = (t: T, key: string) => t(key).split('{')[0]?.trim() ?? '';

/**
 * The header's product switcher (M10 spec §2.4), whichever product it names: there only when the person sees more than
 * one product.
 */
export function productSwitcher(header: Locator, t: T): Locator {
  const [, ending = ''] = t('app.nav.switchProduct').split('{product}');
  return header.getByRole('button', { name: new RegExp(`${ending.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) });
}

/** The names in the phone's bar that don't show whole: cut, or running into the next one. */
export function cutNames(bar: Locator): Promise<string[]> {
  return bar.evaluate((nav) =>
    [...nav.querySelectorAll<HTMLElement>('a, button')]
      .filter((entry) =>
        [entry, ...entry.querySelectorAll<HTMLElement>('span')].some(
          (part) => part.scrollWidth > part.clientWidth || part.scrollHeight > part.clientHeight,
        ),
      )
      .map((entry) => entry.textContent),
  );
}

/** A status line that says `text`. */
export const said = (scope: Page | Locator, text: string) => scope.getByRole('status').filter({ hasText: text });

/** Today in `zone`, as `YYYY-MM-DD`. */
export function todayIn(zone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(),
  );
}

/** The first instant of `day` (`YYYY-MM-DD`) in `zone`, as an ISO string. */
export function startOfDay(day: string, zone: string): string {
  const guess = Date.parse(`${day}T00:00:00Z`);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(guess));
  const part = (type: string) => parts.find((found) => found.type === type)?.value ?? '00';
  const local = Date.parse(`${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:00Z`);
  return new Date(guess - (local - guess)).toISOString();
}

/** A CSV file for an `<input type="file">`. */
export function csvFile(lines: readonly string[]) {
  return { name: 'people.csv', mimeType: 'text/csv', buffer: Buffer.from(`${lines.join('\n')}\n`) };
}

/** A Monday whose week has five working days in `found`'s calendar (no public holiday in it), within one year. */
export async function workingMonday(api: Api, found: { organization: string; calendar: string }): Promise<string> {
  for (let week = 3; week < 30; week += 1) {
    const monday = mondayIn(week);
    if (monday.slice(0, 4) !== addDays(monday, 4).slice(0, 4)) continue;
    const { working } = await api.library<{ working: { start: string }[] }>(
      'GET',
      `/calendars/${found.calendar}/working-time?from=${monday}T00:00:00Z&to=${addDays(monday, 5)}T00:00:00Z`,
      undefined,
      found.organization,
    );
    if (new Set(working.map((interval) => interval.start.slice(0, 10))).size === 5) return monday;
  }
  throw new Error('no week without a public holiday');
}
