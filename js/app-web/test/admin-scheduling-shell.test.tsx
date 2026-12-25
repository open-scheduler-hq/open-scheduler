/** The admin area's navigation in four groups (M10 spec §2.5: Advanced holds the scheduling screens) and its sections. */
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { adminApi, organizationOut } from './admin';
import { json } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

const GROUPS: [string, string[]][] = [
  ['Products', ['Products']],
  ['People', ['Organization', 'Members', 'Groups', 'Roles', 'Assignments']],
  ['Advanced', ['Workspaces', 'Resource types', 'Resources', 'Calendars']],
  ['Integrations', ['Webhooks', 'AI', 'Plugins', 'Data']],
];

const SECTIONS: [string, string][] = [
  ['advanced/workspaces', 'Workspaces'],
  ['advanced/resource-types', 'Resource types'],
  ['advanced/resources', 'Resources'],
  ['advanced/calendars', 'Calendars'],
  ['webhooks', 'Webhooks'],
  ['plugins', 'Plugins'],
  ['data', 'Data'],
];

describe('the organization’s administration', () => {
  it('groups its sections under four headings, in order', async () => {
    renderApp('/o/a/admin/organization', adminApi({ 'GET /api/app/v1/organization': () => json(organizationOut()) }));
    const nav = await screen.findByRole('navigation', { name: 'Administration' });
    expect(
      within(nav)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(GROUPS.map(([group]) => group));
    for (const [group, links] of GROUPS) {
      const list = within(nav).getByRole('list', { name: group });
      expect(
        within(list)
          .getAllByRole('link')
          .map((link) => link.textContent),
      ).toEqual(links);
    }
  });

  it.each(SECTIONS)('opens /o/a/admin/%s inside the area, marked in the navigation', async (path, label) => {
    renderApp(`/o/a/admin/${path}`, adminApi());
    expect(await screen.findByRole('heading', { level: 1, name: label })).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Administration' });
    const link = within(nav).getByRole('link', { name: label });
    expect([link.getAttribute('href'), link.getAttribute('aria-current')]).toEqual([`/o/a/admin/${path}`, 'page']);
  });

  it('shows the new sections only to the organization’s administrators', async () => {
    // Who administers a workspace is read from its actions; here, nobody.
    renderApp(
      '/o/a/admin/advanced/resources',
      apiFor(sessionOut(), undefined, {
        'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null, actions: {} }),
      }),
    );
    expect(
      await screen.findByText("Only the organization's administrators and a workspace's administrators can open this."),
    ).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Resources' })).toBeNull();
  });
});
