/**
 * The People list (M10 spec §4.1, §4.2): every member reads it, private fields only where the server sends them; people
 * managers add, import and see the nightly check; inviters select people and invite them, with what was skipped and
 * why; former staff on request.
 */

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { choose, mouse } from './controls';
import { json, refused } from './fake-api';
import { MUNICH, PEOPLE, peopleWorld, personOut } from './people';
import { renderApp, statusOut } from './render';

const ANA = personOut('p-ana', 'Ana', {
  fields: { email: 'ana@x.example', team: 'design', job_role: 'engineer', location: 'loc-berlin' },
});
const BO = personOut('p-bo', 'Bo', { fields: { team: 'sales', location: MUNICH }, location_id: MUNICH });
const MANAGER = ['products.people_write', 'products.people_plan', 'products.people_invite'];

const table = () => screen.findByRole('table', { name: 'People' });
const rowOf = async (name: string) => {
  const link = await within(await table()).findByRole('link', { name });
  return link.closest('tr') as HTMLElement;
};

/** Filters by `option`, once the filter offers it: its options are read beside the people. */
async function filterBy(filter: string, option: string) {
  const select = screen.getByRole('combobox', { name: filter });
  const found = (await within(select).findByRole('option', { name: option })) as HTMLOptionElement;
  fireEvent.change(select, { target: { value: found.value } });
}

describe('the People list', () => {
  it('lists people with their team, job role and location', async () => {
    renderApp('/o/a/people', peopleWorld({ people: [ANA, BO], can: MANAGER }));
    // The labels, the locations and what the manager may see are reads of their own, beside the people.
    const ana = await rowOf('Ana');
    expect(await within(ana).findByText('Design')).toBeTruthy();
    expect(await within(ana).findByText('Engineer')).toBeTruthy();
    expect(await within(ana).findByText('Berlin')).toBeTruthy();
    expect(await within(ana).findByText('ana@x.example')).toBeTruthy();
    expect(await within(await rowOf('Bo')).findByText('Munich')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Ana' }).getAttribute('href')).toBe('/o/a/people/p-ana');
  });

  it('marks someone whose last day has passed', async () => {
    renderApp('/o/a/people', peopleWorld({ people: [{ ...BO, active_until: '2020-03-31' }] }));
    expect(within(await rowOf('Bo')).getByText('Left')).toBeTruthy();
  });

  it('shows a member no Email column and no button that changes People', async () => {
    // The member is Ana: the server sends her own Email, and still no column shows it.
    renderApp('/o/a/people', peopleWorld({ people: [{ ...ANA, user_id: 'u-alice' }, BO] }));
    await rowOf('Ana');
    expect(within(await table()).queryByRole('columnheader', { name: 'Email' })).toBeNull();
    for (const name of ['Add a person', 'Import CSV', 'Teams, job roles and skills']) {
      expect(screen.queryByRole('link', { name })).toBeNull();
    }
    expect(screen.queryByRole('checkbox', { name: 'Select Ana' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Invite/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Last check' })).toBeNull();
  });

  it('gives people managers adding, importing and the lists', async () => {
    renderApp('/o/a/people', peopleWorld({ people: [ANA], can: MANAGER }));
    expect((await screen.findByRole('link', { name: 'Add a person' })).getAttribute('href')).toBe('/o/a/people/new');
    expect(screen.getByRole('link', { name: 'Import CSV' }).getAttribute('href')).toBe('/o/a/people/import');
    expect(screen.getByRole('link', { name: 'Teams, job roles and skills' }).getAttribute('href')).toBe(
      '/o/a/people/lists',
    );
  });

  it('shows a manager’s buttons together once the people are read, so none moves away from a finger', async () => {
    let answer = (_people: (typeof ANA)[]) => {};
    const api = peopleWorld({
      can: MANAGER,
      more: {
        'GET /api/v1/plugins/products/people': () =>
          new Promise<Response>((resolve) => {
            answer = (people) => resolve(json({ items: people, next_cursor: null }));
          }),
      },
    });
    renderApp('/o/a/people', api);
    await screen.findByRole('searchbox', { name: 'Search people' });
    // The invitations are asked for once the manager's rights are known: the buttons could be there now.
    await waitFor(() => expect(api.requests.some((request) => /invitations$/.test(request.path))).toBe(true));
    const buttons = () =>
      ['Add a person', 'Import CSV', 'Teams, job roles and skills'].filter((name) =>
        screen.queryByRole('link', { name }),
      );
    expect(buttons()).toEqual([]);
    await act(async () => answer([ANA]));
    await rowOf('Ana');
    expect(buttons()).toHaveLength(3);
  });

  it('sends its search and filters', async () => {
    const api = peopleWorld({ people: [ANA] });
    renderApp('/o/a/people', api);
    await rowOf('Ana');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search people' }), { target: { value: 'an' } });
    await filterBy('Team', 'Design');
    await filterBy('Job role', 'Engineer');
    await filterBy('Location', 'Munich');
    await waitFor(() => {
      const last = api.requests.filter((request) => request.path === PEOPLE).at(-1);
      expect(Object.fromEntries(last?.query ?? [])).toMatchObject({
        q: 'an',
        team: 'design',
        job_role: 'engineer',
        location: MUNICH,
        limit: '100',
      });
    });
  });

  describe('who comes back to it from a person', () => {
    const reads = (world: ReturnType<typeof peopleWorld>) =>
      world.requests.filter((request) => request.method === 'GET' && request.path === PEOPLE);
    const shown = () => ({
      search: (screen.getByRole('searchbox', { name: 'Search people' }) as HTMLInputElement).value,
      team: (screen.getByRole('combobox', { name: 'Team' }) as HTMLSelectElement).value,
      former: (screen.getByRole('checkbox', { name: 'Show former staff' }) as HTMLInputElement).checked,
    });

    /** The list, narrowed to the Bo of Sales, former staff too; then Bo's page. */
    async function toBo() {
      const world = peopleWorld({
        people: [ANA, BO],
        can: MANAGER,
        more: { [`POST ${PEOPLE}/{person_id}/remove`]: () => json({ outcome: 'deleted' }) },
      });
      const app = renderApp('/o/a/people', world);
      await rowOf('Bo');
      await filterBy('Team', 'Sales');
      fireEvent.click(screen.getByRole('checkbox', { name: 'Show former staff' }));
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search people' }), { target: { value: 'Bo' } });
      await waitFor(() => expect(reads(world).at(-1)?.query.get('q')).toBe('Bo'));
      const list = app.location();
      fireEvent.click(await within(await table()).findByRole('link', { name: 'Bo' }));
      await screen.findByRole('heading', { level: 1, name: 'Bo' });
      return { world, app, list };
    }

    it('finds it narrowed as it was, by Back; a name searched for is never in the address', async () => {
      const { world, app, list } = await toBo();
      expect(list).toBe('/o/a/people?team=sales&former=1');
      const before = reads(world).length;
      app.go(-1);
      await screen.findByRole('heading', { level: 1, name: 'People' });
      await waitFor(() => expect(shown()).toEqual({ search: 'Bo', team: 'sales', former: true }));
      // Read so at once: not the whole list first.
      const first = reads(world)[before];
      expect([first?.query.get('q'), first?.query.get('team'), first?.query.get('include_former')]).toEqual([
        'Bo',
        'sales',
        'true',
      ]);
      expect(app.visited().join(' ')).not.toContain('Bo');
    });

    it('finds it so once the person is removed', async () => {
      const { app, list } = await toBo();
      fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Remove Bo' }));
      expect(await screen.findByText('Removed.')).toBeTruthy();
      expect(app.location()).toBe(list);
      await waitFor(() => expect(shown()).toEqual({ search: 'Bo', team: 'sales', former: true }));
    });

    it('finds it so by the page’s own link too', async () => {
      const { app, list } = await toBo();
      fireEvent.click(screen.getByRole('link', { name: 'Back to People' }));
      await screen.findByRole('heading', { level: 1, name: 'People' });
      expect(app.location()).toBe(list);
      await waitFor(() => expect(shown()).toEqual({ search: 'Bo', team: 'sales', former: true }));
    });
  });

  it.each([
    ['Teams, job roles and skills', '/o/a/people/lists'],
    ['Import CSV', '/o/a/people/import'],
  ])('is as it was when the page of “%s” leads back to it', async (button, path) => {
    const app = renderApp('/o/a/people', peopleWorld({ people: [ANA, BO], can: MANAGER }));
    await rowOf('Bo');
    await filterBy('Team', 'Sales');
    fireEvent.click(await screen.findByRole('link', { name: button }));
    await waitFor(() => expect(app.location()).toBe(path));
    fireEvent.click(await screen.findByRole('link', { name: 'Back to People' }));
    await screen.findByRole('heading', { level: 1, name: 'People' });
    expect(app.location()).toBe('/o/a/people?team=sales');
  });

  it.each([
    ['/o/a/people/lists', 'Only people managers change the lists.'],
    ['/o/a/people/import', 'Only people managers import people.'],
  ])('is led back to from %s by who may not use it', async (path, said) => {
    renderApp(path, peopleWorld({ people: [ANA] }));
    expect(await screen.findByText(said)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to People' }).getAttribute('href')).toBe('/o/a/people');
  });

  it('starts afresh when the navigation leads to it, also from itself', async () => {
    const app = renderApp('/o/a/people', peopleWorld({ people: [ANA, BO], can: MANAGER }));
    await rowOf('Bo');
    await filterBy('Team', 'Sales');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search people' }), { target: { value: 'Bo' } });
    await waitFor(() => expect((app.current()?.state as { search?: string } | null)?.search).toBe('Bo'));
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Navigation' })).getByRole('link', { name: 'People' }),
    );
    await waitFor(() => expect(app.location()).toBe('/o/a/people'));
    expect((screen.getByRole('searchbox', { name: 'Search people' }) as HTMLInputElement).value).toBe('');
    expect((screen.getByRole('combobox', { name: 'Team' }) as HTMLSelectElement).value).toBe('');
    // Back finds it narrowed again, the search with the filter; Forward the whole list.
    app.go(-1);
    await waitFor(() => expect(app.location()).toBe('/o/a/people?team=sales'));
    expect((screen.getByRole('searchbox', { name: 'Search people' }) as HTMLInputElement).value).toBe('Bo');
    app.go(1);
    await waitFor(() => expect(app.location()).toBe('/o/a/people'));
    expect((screen.getByRole('searchbox', { name: 'Search people' }) as HTMLInputElement).value).toBe('');
  });

  it('keeps a search under the dialog that adds somebody, also one typed just before', async () => {
    const api = peopleWorld({ people: [ANA, BO], can: MANAGER });
    const app = renderApp('/o/a/people', api);
    await rowOf('Bo');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search people' }), { target: { value: 'Bo' } });
    fireEvent.click(await screen.findByRole('link', { name: 'Add a person' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a person' });
    await waitFor(() => expect(api.requests.some((request) => request.query.get('q') === 'Bo')).toBe(true));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/people'));
    expect((screen.getByRole('searchbox', { name: 'Search people' }) as HTMLInputElement).value).toBe('Bo');
    await waitFor(() => expect((app.current()?.state as { search?: string } | null)?.search).toBe('Bo'));
  });

  it.each(['the search first', 'the search last'])('keeps both of two choices made at once, %s', async (order) => {
    const app = renderApp('/o/a/people', peopleWorld({ people: [ANA, BO], can: MANAGER }));
    await rowOf('Bo');
    const box = screen.getByRole('searchbox', { name: 'Search people' });
    fireEvent.change(box, { target: { value: 'Bo' } });
    const steps = [
      () => fireEvent.keyDown(box, { key: 'Enter' }),
      () => fireEvent.click(screen.getByRole('checkbox', { name: 'Show former staff' })),
    ];
    // Before the first is drawn.
    act(() => {
      for (const step of order === 'the search first' ? steps : steps.reverse()) step();
    });
    await waitFor(() => expect(app.location()).toBe('/o/a/people?former=1'));
    expect((app.current()?.state as { search?: string } | null)?.search).toBe('Bo');
  });

  it('leaves out a team of its address that isn’t there any more', async () => {
    const world = peopleWorld({ people: [ANA, BO], can: MANAGER });
    renderApp('/o/a/people?team=gone', world);
    expect(await rowOf('Ana')).toBeTruthy();
    const last = () => world.requests.filter((request) => request.method === 'GET' && request.path === PEOPLE).at(-1);
    await waitFor(() => expect(last()?.query.get('team')).toBeNull());
  });

  it('filters by what is picked from the lists with a mouse', async () => {
    mouse();
    const api = peopleWorld({ people: [ANA] });
    renderApp('/o/a/people', api);
    await rowOf('Ana');
    await within(await rowOf('Ana')).findByText('Design'); // the lists' options are there
    await choose(screen.getByRole('combobox', { name: 'Team' }), 'Design');
    await choose(screen.getByRole('combobox', { name: 'Location' }), 'Munich');
    const asked = () =>
      Object.fromEntries(api.requests.filter((request) => request.path === PEOPLE).at(-1)?.query ?? []);
    await waitFor(() => expect(asked()).toEqual({ limit: '100', team: 'design', location: MUNICH }));
    await choose(screen.getByRole('combobox', { name: 'Team' }), 'All');
    await waitFor(() => expect(asked()).toEqual({ limit: '100', location: MUNICH }));
  });

  it('offers adding someone where nobody is yet, once, and not where the search finds nobody', async () => {
    const view = renderApp('/o/a/people', peopleWorld({ can: MANAGER }));
    expect(await screen.findByText('No one here yet.')).toBeTruthy();
    expect(await screen.findAllByRole('link', { name: 'Add a person' })).toHaveLength(1);
    view.unmount();
    const some = peopleWorld({
      can: MANAGER,
      more: {
        'GET /api/v1/plugins/products/people': (request) =>
          json({ items: request.query.get('q') ? [] : [ANA], next_cursor: null }),
      },
    });
    renderApp('/o/a/people', some);
    await rowOf('Ana');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search people' }), { target: { value: 'zoe' } });
    const none = await screen.findByText('No one matches the search and the filters.');
    // Beside the title still, as while the list was whole, and not under the sentence.
    const add = screen.getByRole('link', { name: 'Add a person' });
    expect(add.compareDocumentPosition(none) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps what is typed before the first people come, and lists only what it finds', async () => {
    // Each read of the people waits until the test answers it, in any order.
    const reads: { q: string | null; answer(people: (typeof ANA)[]): void }[] = [];
    const api = peopleWorld({
      can: MANAGER,
      more: {
        'GET /api/v1/plugins/products/people': (request) =>
          new Promise<Response>((resolve) => {
            reads.push({
              q: request.query.get('q'),
              answer: (people) => resolve(json({ items: people, next_cursor: null })),
            });
          }),
      },
    });
    renderApp('/o/a/people', api);
    const search = (await screen.findByRole('searchbox', { name: 'Search people' })) as HTMLInputElement;
    fireEvent.change(search, { target: { value: 'Bo' } });
    await waitFor(() => expect(reads.map((read) => read.q)).toEqual([null, 'Bo']));
    expect(screen.queryByRole('table', { name: 'People' })).toBeNull();
    // The answer to the text comes first, that to the empty search after it.
    reads[1]?.answer([BO]);
    await rowOf('Bo');
    await act(async () => reads[0]?.answer([ANA, BO]));
    expect(
      within(await table())
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Bo']);
    // The same field, with its text, whatever was drawn meanwhile.
    expect(search.isConnected).toBe(true);
    expect(search.value).toBe('Bo');
  });

  it('leaves the focus in the search for someone who is in it as soon as it is there', async () => {
    // What a quick person, or a browser test, does between the page's first drawing and React's effects after it.
    const field = new Promise<HTMLElement>((found) => {
      const watch = new MutationObserver(() => {
        const search = document.querySelector<HTMLElement>('main input[type="search"]');
        if (!search) return;
        watch.disconnect();
        search.focus();
        found(search);
      });
      watch.observe(document.body, { childList: true, subtree: true });
    });
    renderApp('/o/a/people', peopleWorld({ people: [ANA] }));
    const search = await field;
    await rowOf('Ana');
    expect(document.activeElement).toBe(search);
  });

  it('shows former staff on request', async () => {
    const api = peopleWorld({ people: [ANA, { ...BO, former: true, name: 'Former person' }] });
    renderApp('/o/a/people', api);
    await rowOf('Ana');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show former staff' }));
    await waitFor(() =>
      expect(
        api.requests
          .filter((request) => request.path === PEOPLE)
          .at(-1)
          ?.query.get('include_former'),
      ).toBe('true'),
    );
    expect(within(await rowOf('Former person')).getByText('Former staff')).toBeTruthy();
  });

  it('reads the next page on "Show more"', async () => {
    const api = peopleWorld({
      more: {
        'GET /api/v1/plugins/products/people': (request) =>
          request.query.get('cursor') === 'c2'
            ? json({ items: [BO], next_cursor: null })
            : json({ items: [ANA], next_cursor: 'c2' }),
      },
    });
    renderApp('/o/a/people', api);
    await rowOf('Ana');
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await rowOf('Bo');
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('says People is not set up yet, and where to set it up to an admin', async () => {
    renderApp('/o/a/people', peopleWorld({ ready: false, tenantAdmin: true }));
    expect(await screen.findByText('People isn’t set up yet.')).toBeTruthy();
    const link = await screen.findByRole('link', { name: 'Enter the company’s country and time zone' });
    expect(link.getAttribute('href')).toBe('/o/a/admin/organization');
  });

  it('says so to a member too, without the link', async () => {
    renderApp(
      '/o/a/people',
      peopleWorld({ more: { 'GET /api/v1/plugins/products/people': () => refused(409, 'products.people_not_ready') } }),
    );
    expect(await screen.findByText('People isn’t set up yet.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Enter the company’s country and time zone' })).toBeNull();
  });
});

describe('inviting from the list', () => {
  it('invites the people selected and says who was skipped and why', async () => {
    const api = peopleWorld({
      people: [ANA, BO],
      can: MANAGER,
      more: {
        'POST /api/app/v1/organization/people-invitations': () =>
          json({
            invited: [{ person_id: 'p-ana', invitation_id: 'i-1' }],
            skipped: [{ person_id: 'p-bo', reason: 'no_email' }],
          }),
      },
    });
    renderApp('/o/a/people', api);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Ana' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Bo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Invite 2 people' }));
    const status = await screen.findByText('Invited 1.');
    expect(status.closest('[role="status"]')).toBeTruthy();
    const line = screen.getByText('Bo has no email address.').closest('li') as HTMLElement;
    expect(within(line).getByRole('link', { name: 'Add it on their page' }).getAttribute('href')).toBe(
      '/o/a/people/p-bo',
    );
    const sent = api.requests.find((request) => request.method === 'POST');
    expect(sent?.body).toEqual({ person_ids: ['p-ana', 'p-bo'] });
  });

  it('says beside the button that is off whom to select, and when everyone shown has an account', async () => {
    const { unmount } = renderApp('/o/a/people', peopleWorld({ people: [ANA, BO], can: MANAGER }));
    const box = await screen.findByRole('checkbox', { name: 'Select Ana' });
    const button = () => screen.getByRole('button', { name: /^Invite/ });
    const told = () => document.getElementById(button().getAttribute('aria-describedby') ?? '')?.textContent;
    // While the invitations are still being read nothing is said yet, so the button names nothing either.
    expect(button().hasAttribute('aria-describedby')).toBe(told() !== undefined);
    await screen.findByText('Select the people to invite.');
    expect(told()).toBe('Select the people to invite.');
    fireEvent.click(box);
    expect(button().hasAttribute('aria-describedby')).toBe(false);
    expect(screen.queryByText('Select the people to invite.')).toBeNull();
    unmount();
    // The first admin, alone in People: there is nobody to select.
    renderApp('/o/a/people', peopleWorld({ people: [{ ...ANA, user_id: 'u-alice' }], can: MANAGER }));
    await screen.findByText(/^Everyone shown here/);
    expect(told()).toBe('Everyone shown here has an account or an invitation. To invite a colleague, add them first.');
  });

  it.each([
    [true, '/o/a/admin/members'],
    [false, undefined],
  ])('says where the link is when no email is sent, with the way there for an admin (%s)', async (tenantAdmin, to) => {
    const api = peopleWorld({
      people: [ANA],
      can: MANAGER,
      tenantAdmin,
      more: {
        'GET /api/app/v1/status': () => json(statusOut({ smtp: false })),
        'POST /api/app/v1/organization/people-invitations': () =>
          json({ invited: [{ person_id: 'p-ana', invitation_id: 'i-1' }], skipped: [] }),
      },
    });
    renderApp('/o/a/people', api);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Ana' }));
    fireEvent.click(screen.getByRole('button', { name: 'Invite 1 person' }));
    expect(await screen.findByText(/^This server sends no email: .*“New link”/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Open Members' })?.getAttribute('href')).toBe(to);
  });

  it('forgets the selection when the search or a filter changes', async () => {
    renderApp('/o/a/people', peopleWorld({ people: [ANA, BO], can: MANAGER }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Ana' }));
    await filterBy('Team', 'Sales');
    await waitFor(() =>
      expect((screen.getByRole('checkbox', { name: 'Select Ana' }) as HTMLInputElement).checked).toBe(false),
    );
    expect((screen.getByRole('button', { name: /^Invite/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers again those the hourly limit held back', async () => {
    const bodies: unknown[] = [];
    const api = peopleWorld({
      people: [ANA, BO],
      can: MANAGER,
      more: {
        'POST /api/app/v1/organization/people-invitations': (request) => {
          bodies.push(request.body);
          return bodies.length === 1
            ? json({
                invited: [{ person_id: 'p-ana', invitation_id: 'i-1' }],
                skipped: [{ person_id: 'p-bo', reason: 'limit' }],
              })
            : json({ invited: [{ person_id: 'p-bo', invitation_id: 'i-2' }], skipped: [] });
        },
      },
    });
    renderApp('/o/a/people', api);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select all shown' }));
    fireEvent.click(screen.getByRole('button', { name: 'Invite 2 people' }));
    expect(await screen.findByText(/hourly limit of invitations/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Invite them again' }));
    await waitFor(() => expect(bodies).toEqual([{ person_ids: ['p-ana', 'p-bo'] }, { person_ids: ['p-bo'] }]));
  });

  it('selects the rows shown, and says how many', async () => {
    const api = peopleWorld({
      can: MANAGER,
      more: {
        'GET /api/v1/plugins/products/people': (request) =>
          request.query.get('cursor') === 'c2'
            ? json({ items: [BO], next_cursor: null })
            : json({ items: [ANA], next_cursor: 'c2' }),
      },
    });
    renderApp('/o/a/people', api);
    await rowOf('Ana');
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await rowOf('Bo');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select all shown' }));
    expect(screen.getByRole('button', { name: 'Invite 2 people' })).toBeTruthy();
  });

  it('marks people with a pending invitation', async () => {
    const pending = {
      id: 'i-1',
      person_id: 'p-bo',
      created_at: '2026-12-01T10:00:00Z',
      expires_at: '2026-12-08T10:00:00Z',
    };
    renderApp(
      '/o/a/people',
      peopleWorld({
        people: [ANA, BO, personOut('p-cy', 'Cy', { user_id: 'u-cy' })],
        can: MANAGER,
        more: { 'GET /api/app/v1/organization/people-invitations': () => json({ items: [pending] }) },
      }),
    );
    expect(await within(await rowOf('Bo')).findByText('Invited')).toBeTruthy();
    expect(within(await rowOf('Cy')).getByText('Linked')).toBeTruthy();
    expect(within(await rowOf('Ana')).queryByText('Invited')).toBeNull();
  });

  it('lists the invitations of people removed since, to withdraw them', async () => {
    const gone = {
      id: 'i-9',
      person_id: 'p-gone',
      created_at: '2026-12-01T10:00:00Z',
      expires_at: '2026-12-08T10:00:00Z',
      gone: true,
    };
    // Not on this page, but still in People: not listed apart.
    const elsewhere = { ...gone, id: 'i-8', person_id: 'p-elsewhere', gone: false };
    let withdrawn = false;
    const api = peopleWorld({
      people: [ANA],
      can: MANAGER,
      more: {
        'GET /api/app/v1/organization/people-invitations': () =>
          json({ items: withdrawn ? [elsewhere] : [gone, elsewhere] }),
        'DELETE /api/app/v1/organization/people-invitations/{invitation_id}': () => {
          withdrawn = true;
          return new Response(null, { status: 204 });
        },
      },
    });
    renderApp('/o/a/people', api);
    const section = (await screen.findByRole('heading', { name: 'Invitations of people no longer in People' }))
      .parentElement as HTMLElement;
    expect(within(section).getAllByRole('button', { name: 'Withdraw' })).toHaveLength(1);
    fireEvent.click(within(section).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: /no longer in People/ })).toBeNull());
    // The server says who is gone: no person is read one by one.
    expect(api.requests.some((request) => /\/people\/p-/.test(request.path))).toBe(false);
    expect(api.requests.some((request) => request.method === 'DELETE' && request.path.endsWith('/i-9'))).toBe(true);
  });
});

describe('the last nightly check', () => {
  it('lists what it repaired, naming the people shown', async () => {
    renderApp(
      '/o/a/people',
      peopleWorld({
        people: [ANA],
        can: MANAGER,
        more: {
          'GET /api/v1/plugins/products/people/check': () =>
            json({
              ran_at: '2026-12-20T02:00:00Z',
              repaired: [
                { code: 'products.calendar_made', resource_id: 'p-ana', workspace_id: null },
                { code: 'products.type_missing', resource_id: null, workspace_id: 'w-1' },
              ],
            }),
        },
      }),
    );
    const section = (await screen.findByRole('heading', { name: 'Last check' })).parentElement as HTMLElement;
    expect(await within(section).findByText('Ana: their own calendar was made again.')).toBeTruthy();
    expect(within(section).getByText('People’s Person type is missing.')).toBeTruthy();
  });

  it('says when it has not run yet', async () => {
    renderApp('/o/a/people', peopleWorld({ people: [ANA], can: MANAGER }));
    const section = (await screen.findByRole('heading', { name: 'Last check' })).parentElement as HTMLElement;
    expect(await within(section).findByText('It hasn’t run yet.')).toBeTruthy();
  });
});
