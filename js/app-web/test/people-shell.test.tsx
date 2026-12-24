/**
 * People and Locations in the shell (M10 spec §2.4): the organization's entries follow People's directory answer —
 * People for every member once People is set up, Locations for those who manage locations — and none without the
 * products plugin. Their pages live at `/o/:org/people…` and `/o/:org/locations`.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NARROW_PX } from '../src/shell/narrow';
import { json, refused } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

function world(directory: { ready: boolean; can: string[] } | null) {
  return apiFor(sessionOut(), undefined, {
    'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null, actions: {} }),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/plugins/products/directory': () => (directory ? json(directory) : refused(404, 'not_found')),
  });
}

const sidebar = () => screen.findByRole('navigation', { name: 'Navigation' });

afterEach(() => vi.restoreAllMocks());

describe('the organization’s People entries', () => {
  it('give every member People once it is set up, and not Locations', async () => {
    renderApp('/o/a/my', world({ ready: true, can: [] }));
    const people = await within(await sidebar()).findByRole('link', { name: 'People' });
    expect(people.getAttribute('href')).toBe('/o/a/people');
    expect(within(await sidebar()).queryByRole('link', { name: 'Locations' })).toBeNull();
  });

  it('give those who manage locations Locations too', async () => {
    renderApp('/o/a/my', world({ ready: true, can: ['products.location_write'] }));
    const locations = await within(await sidebar()).findByRole('link', { name: 'Locations' });
    expect(locations.getAttribute('href')).toBe('/o/a/locations');
  });

  it('are left out until People is set up', async () => {
    renderApp('/o/a/my', world({ ready: false, can: ['products.location_write'] }));
    await screen.findByRole('heading', { level: 1 });
    await waitFor(() => expect(screen.queryByRole('link', { name: 'People' })).toBeNull());
    expect(screen.queryByRole('link', { name: 'Locations' })).toBeNull();
  });

  it('are left out without the products plugin', async () => {
    renderApp('/o/a/my', world(null));
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('link', { name: 'People' })).toBeNull();
  });

  it('are under More on a phone', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query.includes(`max-width: ${NARROW_PX - 0.02}px`),
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          addListener: () => undefined,
          removeListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    renderApp('/o/a/my', world({ ready: true, can: [] }));
    const bar = await screen.findByRole('navigation', { name: 'Navigation' });
    fireEvent.click(await within(bar).findByRole('button', { name: 'More' }));
    const sheet = document.getElementById(
      within(bar).getByRole('button', { name: 'More' }).getAttribute('aria-controls') ?? '',
    ) as HTMLElement;
    expect(within(sheet).getByRole('link', { name: 'People' })).toBeTruthy();
  });

  it.each([
    ['/o/a/people', 'People'],
    ['/o/a/people/new', 'Add a person'],
    ['/o/a/people/import', 'Import people'],
    ['/o/a/people/lists', 'Teams, job roles and skills'],
    ['/o/a/locations', 'Locations'],
  ])('open %s', async (path, heading) => {
    renderApp(path, world({ ready: true, can: ['products.people_write', 'products.location_write'] }));
    expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeTruthy();
  });
});
