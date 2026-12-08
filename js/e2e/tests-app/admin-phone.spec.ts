/**
 * The admin screens on a phone and a tablet, in German (part G plan, Task 10): every organization and instance
 * section, a group's and a role's page, and the open forms fit the screen's width, with their headings in German, and
 * without a CSP violation or a page error (the fixture).
 */
import type { Page } from '@playwright/test';
import { openFromMenu, openRowActions, openSection } from './admin';
import { PEOPLE, readSeed, signedIn } from './api';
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

test.use({ locale: 'de-DE' });

for (const viewport of [
  { width: 360, height: 740 },
  { width: 768, height: 1024 },
]) {
  test.describe(`at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, hasTouch: viewport.width < 600, isMobile: viewport.width < 600 });

    test('every admin section, page and form fits, in German', async ({ page }) => {
      test.slow();
      const retry = test.info().retry;
      const seed = readSeed();
      const organization = seed.organization;
      const alice = await signedIn(PEOPLE.alice);
      const group = await alice.app<{ id: string; name: string }>(
        'POST',
        '/organization/groups',
        { name: `Telefon ${viewport.width} ${retry + 1}` },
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
      await page.getByRole('button', { name: t('app.cancel'), exact: true }).click();
      const bob = page
        .getByRole('table', { name: t('app.admin.members') })
        .getByRole('row')
        .filter({ hasText: PEOPLE.bob.email });
      await bob.getByRole('button', { name: t('app.members.groups'), exact: true }).click();
      const dialog = page.getByRole('dialog', { name: t('app.members.groupsOf', { name: PEOPLE.bob.name }) });
      await expect(dialog).toBeVisible();
      await stillFits(page, 'the groups dialog', width);
      await dialog.getByRole('button', { name: t('app.cancel'), exact: true }).click();

      // Groups and a group's page; roles and a role's page; the assignments and their form.
      await openSection(page, ORGANIZATION, 'app.admin.groups', t);
      await fits(page, t('app.admin.groups'), width);
      await page.getByRole('link', { name: group.name, exact: true }).click();
      await fits(page, group.name, width);
      await openSection(page, ORGANIZATION, 'app.admin.roles', t);
      await fits(page, t('app.admin.roles'), width);
      await page.getByRole('link', { name: member.name, exact: true }).click();
      await fits(page, member.name, width);
      await openSection(page, ORGANIZATION, 'app.admin.assignments', t);
      await fits(page, t('app.admin.assignments'), width);
      await page.getByRole('button', { name: t('app.assignments.add'), exact: true }).click();
      await expect(page.getByRole('form', { name: t('app.assignments.add') })).toBeVisible();
      await stillFits(page, 'the assignment form', width);

      // The instance's sections, with the provider form and a new organization's form.
      await openFromMenu(page, PEOPLE.alice, 'app.shell.instanceAdministration', t);
      await fits(page, t('app.instance.settings'), width);
      await openSection(page, INSTANCE, 'app.instance.email', t);
      await fits(page, t('app.instance.email'), width);
      await openSection(page, INSTANCE, 'app.instance.signIn', t);
      await fits(page, t('app.instance.signIn'), width);
      await page.getByRole('button', { name: t('app.providers.add'), exact: true }).click();
      await expect(page.getByRole('form', { name: t('app.providers.newForm') })).toBeVisible();
      await stillFits(page, 'the provider form', width);
      await openSection(page, INSTANCE, 'app.instance.organizations', t);
      await fits(page, t('app.instance.organizations'), width);
      await page.getByRole('button', { name: t('app.organizations.new'), exact: true }).click();
      await expect(page.getByRole('form', { name: t('app.organizations.new') })).toBeVisible();
      await stillFits(page, 'the new organization form', width);
      await openSection(page, INSTANCE, 'app.instance.users', t);
      await fits(page, t('app.instance.users'), width);

      // A link shown once comes into view with the focus, wherever its row is (review I2).
      const bobRow = page
        .getByRole('table', { name: t('app.instance.users') })
        .getByRole('row')
        .filter({ hasText: PEOPLE.bob.email });
      await openRowActions(bobRow);
      await bobRow.getByRole('button', { name: t('app.users.resetLinkButton'), exact: true }).click();
      const link = page.getByLabel(t('app.users.resetLink', { email: PEOPLE.bob.email }), { exact: true });
      await expect(link).toBeFocused();
      await expect(link).toBeInViewport();
      await stillFits(page, 'the reset link', width);
    });
  });
}
