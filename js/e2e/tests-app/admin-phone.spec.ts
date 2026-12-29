/**
 * The admin screens on a phone and a tablet, in German: every
 * organization and instance section, a group's, a role's, a workspace's, a quota's and a webhook's page, and the forms, in
 * dialogs over their lists or open in their page, fit the screen's width, with their headings in German, and without a CSP
 * violation or a page error (the fixture). What moves and removes a field's definition stands in one line with what
 * opens the rest of it.
 */
import type { Locator, Page } from '@playwright/test';
import {
  misplacedChoices,
  openedOver,
  openFromMenu,
  openSection,
  rowMenuEntry,
  unstyledButtons,
  wrappedHeaders,
} from './admin';
import { PEOPLE, readSeed, signedIn } from './api';
import { choose } from './controls';
import { expect, test } from './fixtures';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('de');
const ORGANIZATION = 'app.admin.title';
const INSTANCE = 'app.instance.title';

/** The page shows `heading` and nothing is wider than the screen. */
async function fits(page: Page, heading: string, width: number): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
  await stillFits(page, heading, width);
}

/** Closes the open dialog, in which something may have been entered. */
async function cancelled(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: t('app.cancel'), exact: true }).click();
  const discard = dialog.getByRole('button', { name: t('app.discard.yes'), exact: true });
  await expect(async () => {
    if (await discard.isVisible()) await discard.click({ timeout: 1000 });
    await expect(dialog).toHaveCount(0, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
}

/** Nothing on the page is wider than the screen (a form or dialog open); the message names what sticks out. */
async function stillFits(page: Page, what: string, width: number): Promise<void> {
  const found = await page.evaluate((screen) => {
    const out = [...document.querySelectorAll('body *')]
      .filter((element) => element.getBoundingClientRect().right > screen + 0.5)
      .slice(0, 6)
      .map(
        (element) =>
          `${element.tagName.toLowerCase()}.${[...element.classList].join('.')} (${Math.round(element.getBoundingClientRect().right)})`,
      );
    return { scrolled: document.documentElement.scrollWidth, out };
  }, width);
  expect(found.scrolled, `${what} at ${width}px: ${found.out.join(', ')}`).toBeLessThanOrEqual(width);
}

/** What stands between two slashes in a text and is on more than one line. */
async function splitWords(part: Locator): Promise<string[]> {
  return part.evaluate((element) => {
    const split: string[] = [];
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      for (const word of (node.textContent ?? '').matchAll(/[^/]+/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        if (new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size > 1) split.push(word[0]);
      }
    }
    return split;
  });
}

/** The dialog `title` is open, and nothing is wider than the screen. */
async function dialogFits(page: Page, title: string, width: number): Promise<Locator> {
  const dialog = await openedOver(page, title);
  await stillFits(page, title, width);
  return dialog;
}

/** What tells this run's names from another browser's and an earlier try's: they share one installation. */
function runName(width: number): string {
  const { project, retry } = test.info();
  return `${width} ${project.name === 'mobile-safari' ? 'S' : 'C'}${retry + 1}`;
}

test.use({ locale: 'de-DE' });

for (const viewport of [
  { width: 360, height: 740 },
  { width: 768, height: 1024 },
]) {
  test.describe(`at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, hasTouch: viewport.width < 600, isMobile: viewport.width < 600 });

    test('every admin section, page and form fits, in German', async ({ page }) => {
      test.slow();
      const seed = readSeed();
      const organization = seed.organization;
      const alice = await signedIn(PEOPLE.alice);
      const group = await alice.app<{ id: string; name: string }>(
        'POST',
        '/organization/groups',
        { name: `Telefon ${runName(viewport.width)}` },
        organization,
      );
      await alice.app('PUT', `/organization/groups/${group.id}/members`, { user_ids: [seed.bob] }, organization);
      const presets = await alice.library<{ id: string; name: string; preset: string | null }[]>(
        'POST',
        '/roles/presets',
        undefined,
        organization,
      );
      const member = presets.find((role) => role.preset === 'member');
      if (!member) throw new Error('no member preset');
      await alice.library(
        'POST',
        '/role-assignments',
        { role_id: member.id, principal: { kind: 'group', id: group.id }, workspace_id: null },
        organization,
      );
      const width = viewport.width;

      await signIn(page, PEOPLE.alice, t);
      await openFromMenu(page, PEOPLE.alice, 'app.shell.administration', t);
      await fits(page, t('app.admin.organization'), width);

      // Members, with the invitation form and two role rows, and a member's groups dialog.
      await openSection(page, ORGANIZATION, 'app.admin.members', t);
      await fits(page, t('app.admin.members'), width);
      await page.getByRole('button', { name: t('app.invitations.new'), exact: true }).click();
      await page.getByRole('button', { name: t('app.invitations.addRole'), exact: true }).click();
      await page.getByRole('button', { name: t('app.invitations.addRole'), exact: true }).click();
      await expect(page.getByRole('group', { name: t('app.invitations.roleRow', { number: 2 }) })).toBeVisible();
      await stillFits(page, 'the invitation form', width);
      await cancelled(page);
      // Searched for: the list shows one page of members, and other tests invite more.
      await page.getByRole('searchbox', { name: t('app.members.search') }).fill(PEOPLE.bob.email);
      const members = page.getByRole('table', { name: t('app.admin.members') }).getByRole('row');
      // The search answers a moment later, with a new list, which closes a menu opened in the old one.
      await expect(members.filter({ hasText: PEOPLE.alice.email })).toHaveCount(0);
      const bob = members.filter({ hasText: PEOPLE.bob.email });
      await (await rowMenuEntry(bob, t('app.members.groups'))).click();
      const dialog = page.getByRole('dialog', { name: t('app.members.groupsOf', { name: PEOPLE.bob.name }) });
      await expect(dialog).toBeVisible();
      await stillFits(page, 'the groups dialog', width);
      await dialog.getByRole('button', { name: t('app.cancel'), exact: true }).click();

      // Groups and a group's page; roles and a role's page; the assignments and their form.
      await openSection(page, ORGANIZATION, 'app.admin.groups', t);
      await fits(page, t('app.admin.groups'), width);
      await page.getByRole('link', { name: group.name, exact: true }).click();
      await fits(page, group.name, width);
      for (const opens of ['app.groups.edit', 'app.groups.addMembers', 'app.groups.giveRole']) {
        await page.getByRole('button', { name: t(opens), exact: true }).click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await stillFits(page, t(opens), width);
        await cancelled(page);
      }
      await openSection(page, ORGANIZATION, 'app.admin.roles', t);
      await fits(page, t('app.admin.roles'), width);
      // A preset role with its default name shows in the page's language.
      const memberShown = t('app.roles.preset.member');
      await page.getByRole('link', { name: memberShown, exact: true }).click();
      await expect(page.getByRole('dialog', { name: t('app.editNamed', { name: memberShown }) })).toBeVisible();
      await expect(page.getByRole('table', { name: t('app.roles.assigned') })).toBeVisible();
      await stillFits(page, 'the role’s dialog', width);
      await cancelled(page);
      await openSection(page, ORGANIZATION, 'app.admin.assignments', t);
      await fits(page, t('app.admin.assignments'), width);
      await page.getByRole('button', { name: t('app.assignments.add'), exact: true }).click();
      await expect(page.getByRole('dialog', { name: t('app.assignments.add') })).toBeVisible();
      await stillFits(page, 'the assignment form', width);
      await cancelled(page);

      // The instance's sections, with the provider form and a new organization's form.
      await openFromMenu(page, PEOPLE.alice, 'app.shell.instanceAdministration', t);
      await fits(page, t('app.instance.settings'), width);
      await openSection(page, INSTANCE, 'app.instance.email', t);
      await fits(page, t('app.instance.email'), width);
      await openSection(page, INSTANCE, 'app.instance.signIn', t);
      await fits(page, t('app.instance.signIn'), width);
      await page.getByRole('button', { name: t('app.providers.add'), exact: true }).click();
      await expect(page.getByRole('dialog', { name: t('app.providers.newForm') })).toBeVisible();
      await stillFits(page, 'the provider form', width);
      await cancelled(page);
      await openSection(page, INSTANCE, 'app.instance.organizations', t);
      await fits(page, t('app.instance.organizations'), width);
      await page.getByRole('button', { name: t('app.organizations.new'), exact: true }).click();
      await expect(page.getByRole('dialog', { name: t('app.organizations.new') })).toBeVisible();
      await stillFits(page, 'the new organization form', width);
      await cancelled(page);
      await openSection(page, INSTANCE, 'app.instance.users', t);
      await fits(page, t('app.instance.users'), width);

      // A link shown once comes into view with the focus, wherever its row is.
      const bobRow = page
        .getByRole('table', { name: t('app.instance.users') })
        .getByRole('row')
        .filter({ hasText: PEOPLE.bob.email });
      // The accounts come 50 at a time in the order of their random ids, and the tests before this one made many: Bob's
      // row may be on any page.
      const more = page.getByRole('button', { name: t('app.showMore'), exact: true });
      await expect(async () => {
        if ((await bobRow.count()) === 0) await more.click({ timeout: 1000 });
        await expect(bobRow).toBeVisible({ timeout: 1000 });
      }).toPass({ timeout: 30_000 });
      await (await rowMenuEntry(bobRow, t('app.users.resetLinkButton'))).click();
      const link = page.getByLabel(t('app.users.resetLink', { email: PEOPLE.bob.email }), { exact: true });
      await expect(link).toBeFocused();
      await expect(link).toBeInViewport();
      await stillFits(page, 'the reset link', width);
    });

    test('every scheduling and integration section, page and form fits, in German', async ({ page }) => {
      test.slow();
      const run = runName(viewport.width);
      const organization = readSeed().organization;
      const alice = await signedIn(PEOPLE.alice);
      const width = viewport.width;
      const workspace = await alice.library<{ id: string; name: string }>(
        'POST',
        '/workspaces',
        { name: `Telefon ${run}`, time_zone: 'Europe/Berlin', description: 'Ein Arbeitsbereich zum Messen' },
        organization,
      );
      const type = await alice.library<{ id: string; name: string }>(
        'POST',
        '/resource-types',
        {
          name: `Mikroskop-Typ ${run}`,
          field_defs: [
            { key: 'etage', label: 'Etage', type: 'select', options: [{ value: '1', label: 'Erste' }] },
            { key: 'seriennummer', label: 'Seriennummer', type: 'text', required: true },
          ],
        },
        organization,
      );
      const resource = await alice.library<{ id: string; name: string }>(
        'POST',
        '/resources',
        { resource_type_id: type.id, name: `Mikroskop ${run}`, fields: { seriennummer: 'M-1' } },
        organization,
      );
      const calendar = await alice.library<{ id: string; name: string }>(
        'POST',
        '/calendars',
        {
          name: `Kalender ${run}`,
          time_zone: 'Europe/Berlin',
          weeks: [{ days: { mon: [{ start: '09:00', end: '17:00' }], fri: [{ start: '09:00', end: '13:00' }] } }],
          holidays: [{ country: 'DE', subdivision: 'BY' }],
          exceptions: [{ start_date: '2026-12-24', end_date: '2026-12-24', name: 'Heiligabend', hours: [] }],
        },
        organization,
      );
      const webhook = await alice.library<{ id: string; url: string }>(
        'POST',
        '/webhooks',
        // An address wider than a phone in any font: the page's heading has to break it.
        {
          // The host fits a phone's line, but not with "https://" before it.
          url: `https://termine.hooks.example/benachrichtigungen/telefon-${run.replace(' ', '-')}`,
          events: ['booking.*', 'resource.created'],
        },
        organization,
      );

      await signIn(page, PEOPLE.alice, t);
      await openFromMenu(page, PEOPLE.alice, 'app.shell.administration', t);

      // Workspaces: the list, each way to start a new one, and a workspace's page with its export and deletion.
      await openSection(page, ORGANIZATION, 'app.admin.workspaces', t);
      await fits(page, t('app.admin.workspaces'), width);
      await page.getByRole('link', { name: t('app.adminWorkspaces.new'), exact: true }).click();
      await dialogFits(page, t('app.adminWorkspaces.new'), width);
      const installed = page.getByLabel(t('app.adminWorkspaces.from.installed'), { exact: true });
      if (await installed.isEnabled()) {
        await installed.check();
        await expect(page.getByLabel(t('app.adminWorkspaces.template'), { exact: true })).toBeVisible();
        await stillFits(page, 'an installed template', width);
      }
      await page.getByLabel(t('app.adminWorkspaces.from.file'), { exact: true }).check();
      await stillFits(page, 'a template file', width);
      await page.goto(`/o/${organization}/admin/advanced/workspaces/${workspace.id}`);
      await fits(page, t('app.workspaceAdmin.settings'), width);

      // Resource types, a new one with a field, and a type's own form.
      await openSection(page, ORGANIZATION, 'app.admin.resourceTypes', t);
      await fits(page, t('app.admin.resourceTypes'), width);
      await page.getByRole('link', { name: t('app.resourceTypes.new'), exact: true }).click();
      const newType = await openedOver(page, t('app.resourceTypes.new'));
      await newType.getByRole('button', { name: t('app.fieldDefs.add'), exact: true }).click();
      await choose(
        newType
          .getByRole('group', { name: t('app.fieldDefs.row', { n: 1 }) })
          .getByLabel(t('app.fieldDefs.type'), { exact: true }),
        { value: 'select' },
      );
      await stillFits(page, 'the new resource type form', width);
      await page.goto(`/o/${organization}/admin/advanced/resource-types/${type.id}`);
      await dialogFits(page, t('app.editNamed', { name: type.name }), width);
      await page.keyboard.press('Escape');

      // Resources, a new one, and a resource's own form with its custom fields.
      await openSection(page, ORGANIZATION, 'app.admin.resources', t);
      await fits(page, t('app.admin.resources'), width);
      await page.getByRole('link', { name: t('app.resources.new'), exact: true }).click();
      const newResource = await openedOver(page, t('app.resources.new'));
      await expect(newResource.getByLabel(t('app.resources.type'), { exact: true })).toBeVisible();
      await stillFits(page, 'the new resource form', width);
      await page.goto(`/o/${organization}/admin/advanced/resources/${resource.id}`);
      const edited = await openedOver(page, t('app.editNamed', { name: resource.name }));
      await expect(edited.getByLabel('Seriennummer')).toHaveValue('M-1');
      await stillFits(page, 'a resource with custom fields', width);
      await page.keyboard.press('Escape');

      // Calendars, a new one with holidays and an exception open some hours, a calendar's own form, and its month.
      await openSection(page, ORGANIZATION, 'app.admin.calendars', t);
      await fits(page, t('app.admin.calendars'), width);
      await page.getByRole('link', { name: t('app.calendars.new'), exact: true }).click();
      const newCalendar = await openedOver(page, t('app.calendars.new'));
      await newCalendar.getByRole('button', { name: t('app.calendars.addHolidays'), exact: true }).click();
      await choose(
        newCalendar
          .getByRole('group', { name: t('app.calendars.holidayRow', { n: 1 }) })
          .getByLabel(t('app.calendars.country'), { exact: true }),
        { value: 'DE' },
      );
      await newCalendar.getByRole('button', { name: t('app.calendars.addException'), exact: true }).click();
      await newCalendar
        .getByRole('group', { name: t('app.calendars.exceptionRow', { n: 1 }) })
        .getByLabel(t('app.calendars.exception.hours'), { exact: true })
        .check();
      await stillFits(page, 'the new calendar form', width);
      // What removes a day's hours stands beside them, on the narrowest phone too.
      const remove = newCalendar.getByRole('button', { name: t('app.calendars.removeHours'), exact: true }).first();
      for (const narrow of width < 600 ? [width, 320] : [width]) {
        await page.setViewportSize({ width: narrow, height: viewport.height });
        const line = await remove.evaluate((button) =>
          [...(button.parentElement?.children ?? [])].map((part) => {
            const { left, right, bottom } = part.getBoundingClientRect();
            return { left, right, bottom: Math.round(bottom) };
          }),
        );
        expect(new Set(line.map((part) => part.bottom)).size, `one line at ${narrow}px`).toBe(1);
        expect(line.every((part, at) => at === 0 || part.left >= (line[at - 1]?.right ?? 0))).toBe(true);
        await stillFits(page, 'the hours', narrow);
      }
      // An exception's hours: on a phone what adds some stands in the name's line, over what removes them.
      const hours = newCalendar
        .getByRole('group', { name: t('app.calendars.exceptionRow', { n: 1 }) })
        .getByRole('group', { name: t('app.calendars.hours'), exact: true });
      for (const narrow of width < 600 ? [width, 320] : [width]) {
        await page.setViewportSize({ width: narrow, height: viewport.height });
        const add = await hours.getByRole('button', { name: t('app.calendars.addHours') }).boundingBox();
        const cross = await hours.getByRole('button', { name: t('app.calendars.removeHours') }).boundingBox();
        if (!add || !cross) throw new Error('a button is missing');
        const over = add.y + add.height <= cross.y;
        const beside = cross.x + cross.width <= add.x;
        expect(narrow < 600 ? over : beside, `the exception's buttons are apart at ${narrow}px`).toBe(true);
      }
      await page.setViewportSize(viewport);
      await page.goto(`/o/${organization}/admin/advanced/calendars/${calendar.id}`);
      await dialogFits(page, t('app.editNamed', { name: calendar.name }), width);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      const calendarRow = page
        .getByRole('row')
        .filter({ has: page.getByRole('link', { name: calendar.name, exact: true }) });
      await calendarRow.getByRole('button', { name: t('app.calendars.workingHours'), exact: true }).click();
      const month = await openedOver(page, t('app.calendars.workingHoursOf', { name: calendar.name }));
      await expect(month.getByRole('table')).toBeVisible();
      await stillFits(page, 'the calendar’s month', width);
      await page.keyboard.press('Escape');

      // Webhooks, a new one with a kind's events open, and a webhook's page with its attempts.
      await openSection(page, ORGANIZATION, 'app.admin.webhooks', t);
      await fits(page, t('app.admin.webhooks'), width);
      await page.getByRole('link', { name: t('app.webhooks.new'), exact: true }).click();
      await expect(page.getByRole('dialog', { name: t('app.webhooks.new') })).toBeVisible();
      await page.getByText(t('app.events.kind.booking'), { exact: true }).first().click();
      await page.getByLabel(t('app.webhooks.workspaceMode.chosen'), { exact: true }).check();
      await stillFits(page, 'the new webhook form', width);
      await page.goto(`/o/${organization}/admin/webhooks/${webhook.id}`);
      await fits(page, webhook.url, width);
      expect(await splitWords(page.getByRole('heading', { level: 1 })), `the address at ${width}px`).toEqual([]);
      await page.getByRole('button', { name: t('app.webhooks.edit'), exact: true }).click();
      await expect(page.getByRole('dialog').getByLabel(t('app.webhooks.url'), { exact: true })).toHaveValue(
        webhook.url,
      );
      await stillFits(page, 'the webhook’s dialog', width);
      await cancelled(page);
      await page.getByRole('button', { name: t('app.webhooks.rotate'), exact: true }).click();
      await expect(page.getByText(t('app.webhooks.rotateWarning'))).toBeVisible();
      await stillFits(page, 'the webhook’s page', width);

      // Plugins and the data exports.
      await openSection(page, ORGANIZATION, 'app.admin.plugins', t);
      await fits(page, t('app.admin.plugins'), width);
      // A permission's name has no space to break at: it stays in its column in any font.
      const main = await page.getByRole('main').evaluate((it) => ({ text: it.scrollWidth, column: it.clientWidth }));
      expect(main.text, 'the plugins’ lists').toBeLessThanOrEqual(main.column);
      await openSection(page, ORGANIZATION, 'app.admin.data', t);
      await fits(page, t('app.admin.data'), width);
      await page.getByLabel(t('app.data.resourcesScope.one'), { exact: true }).check();
      await stillFits(page, 'the data exports', width);
    });

    test('a workspace’s sections, pages and forms fit, in German', async ({ page }) => {
      test.slow();
      const run = runName(viewport.width);
      const organization = readSeed().organization;
      const alice = await signedIn(PEOPLE.alice);
      const width = viewport.width;
      const workspace = await alice.library<{ id: string; name: string }>(
        'POST',
        '/workspaces',
        { name: `Arbeitsbereich ${run}`, time_zone: 'Europe/Berlin' },
        organization,
      );
      await alice.library(
        'POST',
        `/workspaces/${workspace.id}/nodes`,
        { label: `Gruppe ${run}`, parent_id: null },
        organization,
      );
      const type = await alice.library<{ id: string; name: string }>(
        'POST',
        '/booking-types',
        { workspace_id: workspace.id, name: `Urlaub ${run}`, approval: 'required', granularity: 'day' },
        organization,
      );
      const quota = await alice.library<{ id: string; name: string }>(
        'POST',
        '/quotas',
        {
          workspace_id: workspace.id,
          name: `Urlaubstage ${run}`,
          booking_type_ids: [type.id],
          unit: 'days',
          per: 'workspace',
          period: 'year',
          allowance: 25,
        },
        organization,
      );
      const period = await alice.library<{ id: string; name: string }>(
        'POST',
        '/blocked-periods',
        {
          workspace_id: workspace.id,
          name: `Inventur ${run}`,
          start: '2027-11-05T23:00:00Z',
          end: '2027-11-07T23:00:00Z',
        },
        organization,
      );
      const base = `/o/${organization}/admin/advanced/workspaces/${workspace.id}`;
      const laidOut = async (where: string) => {
        await stillFits(page, where, width);
        expect(await misplacedChoices(page), where).toEqual([]);
        expect(await unstyledButtons(page), where).toEqual([]);
      };

      await signIn(page, PEOPLE.alice, t);
      await page.goto(base);
      await fits(page, t('app.workspaceAdmin.settings'), width);
      await laidOut('the workspace’s settings');

      // Its navigation reaches each section; each section and each form in it fits.
      const section = async (label: string) => {
        await page
          .getByRole('navigation', { name: workspace.name, exact: true })
          .getByRole('link', { name: t(label), exact: true })
          .click();
        await fits(page, t(label), width);
        await laidOut(t(label));
      };
      /** What closes an open form nothing was entered in. */
      const closed = async (form: Locator) => {
        await form.getByRole('button', { name: t('app.cancel'), exact: true }).click();
        await expect(form).toHaveCount(0);
      };
      await section('app.workspaceAdmin.tree');
      for (const code of ['app.tree.addResources', 'app.tree.addGroup']) {
        await page.getByRole('button', { name: t(code), exact: true }).click();
        const adding = await openedOver(page, t(code));
        await laidOut(t(code));
        await closed(adding);
      }
      await section('app.workspaceAdmin.bookingTypes');
      await page.getByRole('link', { name: t('app.bookingTypes.new'), exact: true }).click();
      const newType = await openedOver(page, t('app.bookingTypes.new'));
      const newRule = newType.getByLabel(t('app.rules.newRule'), { exact: true });
      if (await newRule.isEnabled()) {
        await newType.getByRole('button', { name: t('app.rules.add'), exact: true }).click();
      }
      await laidOut('the new booking type form');
      await page.goto(`${base}/booking-types/${type.id}`);
      const ofType = await openedOver(page, t('app.editNamed', { name: type.name }));
      await laidOut('a booking type’s form');
      await closed(ofType);
      const typeRow = page.getByRole('row').filter({ has: page.getByRole('link', { name: type.name, exact: true }) });
      await typeRow.getByRole('button', { name: t('app.budget.title'), exact: true }).click();
      const budget = await openedOver(page, t('app.budget.of', { type: type.name }));
      await expect(budget.getByLabel(t('app.budget.hours'), { exact: true })).toBeVisible();
      await laidOut('a booking type’s budget');
      await closed(budget);

      await section('app.workspaceAdmin.quotas');
      await page.getByRole('link', { name: t('app.quotas.new'), exact: true }).click();
      await openedOver(page, t('app.quotas.new'));
      await laidOut('the new quota form');
      await page.goto(`${base}/quotas/${quota.id}`);
      await fits(page, quota.name, width);
      await expect(page.getByLabel(t('app.quotas.on'), { exact: true })).toBeVisible();
      await expect(page.getByRole('table', { name: t('app.quotas.balances') })).toBeVisible();
      if (width >= 600) {
        expect(await wrappedHeaders(page.getByRole('table', { name: t('app.quotas.balances') }))).toEqual([]);
      }
      await laidOut('a quota’s page');
      for (const [open, title] of [
        [t('app.quotas.edit'), t('app.editNamed', { name: quota.name })],
        [t('app.grants.add'), t('app.grants.add')],
        [t('app.allowances.add'), t('app.allowances.add')],
      ] as const) {
        await page.getByRole('button', { name: open, exact: true }).first().click();
        const form = await openedOver(page, title);
        await laidOut(title);
        await closed(form);
      }

      await section('app.workspaceAdmin.blockedPeriods');
      await page.getByRole('link', { name: t('app.blocked.new'), exact: true }).click();
      const newPeriod = await openedOver(page, t('app.blocked.new'));
      await newPeriod.getByLabel(t('app.blocked.allDay'), { exact: true }).uncheck();
      await newPeriod.getByLabel(t('app.blocked.chosenTypes'), { exact: true }).check();
      await newPeriod.getByLabel(t('app.blocked.chosenEntries'), { exact: true }).check();
      await laidOut('the new blocked period form');
      await page.goto(`${base}/blocked-periods/${period.id}`);
      const ofPeriod = await openedOver(page, t('app.editNamed', { name: period.name }));
      await laidOut('a blocked period’s form');
      await closed(ofPeriod);

      await section('app.workspaceAdmin.assignments');
      await page.getByRole('button', { name: t('app.assignments.add'), exact: true }).click();
      await expect(page.getByRole('dialog', { name: t('app.assignments.add') })).toBeVisible();
      await laidOut('the new assignment form');
      await cancelled(page);
      await section('app.workspaceAdmin.data');
    });
  });
}

test.describe('a field’s definition', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('has its three signs in one line with “Beschreibung und Schlüssel”, each large enough for a finger', async ({
    page,
  }) => {
    await signIn(page, PEOPLE.alice, t);
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`/o/${readSeed().organization}/admin/advanced/resource-types/new`);
      await page.getByRole('button', { name: t('app.fieldDefs.add'), exact: true }).click();
      const field = page.getByRole('group', { name: t('app.fieldDefs.row', { n: 1 }), exact: true });
      const boxOf = async (code: string) => {
        const box = await field.getByRole('button', { name: t(code), exact: true }).boundingBox();
        if (!box) throw new Error(`no ${code}`);
        return { ...box, middle: Math.round(box.y + box.height / 2) };
      };
      const fold = await boxOf('app.fieldDefs.more');
      let before = fold;
      for (const code of ['app.fieldDefs.up', 'app.fieldDefs.down', 'app.fieldDefs.remove']) {
        const sign = await boxOf(code);
        expect(Math.abs(sign.middle - fold.middle), `${code} at ${width}px`).toBeLessThanOrEqual(1);
        expect(sign.x).toBeGreaterThanOrEqual(before.x + before.width);
        expect(Math.min(sign.width, sign.height)).toBeGreaterThanOrEqual(44);
        before = sign;
      }
      expect(fold.height).toBeGreaterThanOrEqual(44);
      await stillFits(page, 'a new field', width);
    }
  });

  test('has room for the longest name of a type, also beside other fields', async ({ page }) => {
    await signIn(page, PEOPLE.alice, t);
    for (const width of [320, 360, 390, 412, 600, 768, 820, 1024, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`/o/${readSeed().organization}/admin/advanced/resource-types/new`);
      await page.getByRole('button', { name: t('app.fieldDefs.add'), exact: true }).click();
      const type = page.locator('[data-field="field_defs.0.type"] select');
      await expect(type).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      // The system's own list says nothing of a text it cuts: each is measured in the list's font.
      const cut = await type.evaluate((select: HTMLSelectElement) => {
        const { fontWeight, fontSize, fontFamily, paddingLeft, paddingRight } = getComputedStyle(select);
        const room = select.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight);
        const pen = document.createElement('canvas').getContext('2d');
        if (!pen) throw new Error('no canvas');
        pen.font = `${fontWeight} ${fontSize} ${fontFamily}`; // `font` itself is empty here
        return [...select.querySelectorAll<HTMLOptionElement>(':scope > option')]
          .map((option) => [option.label, Math.ceil(pen.measureText(option.label).width - room)] as const)
          .filter(([, over]) => over > 0);
      });
      expect.soft(cut, `at ${width}px`).toEqual([]);
    }
  });
});
