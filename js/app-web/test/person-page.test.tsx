/**
 * A person's page (M10 spec §4.1, §4.2, §4.4): in a dialog over it, people managers change everything but who the person
 * is, planners only Team, Job role and Skills, the person reads their own; the working week; the account (linked, the
 * emails differ, a second match, linking by hand, inviting, withdrawing); removing, which deletes or keeps as former
 * staff. Adding a person, and oneself, in a dialog over the People list.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Person } from '../src/api/types';
import { choose, mouse, setDay, setTime } from './controls';
import { type Handler, json, refused } from './fake-api';
import { BERLIN, MUNICH, PEOPLE, peopleWorld, personOut, personType } from './people';
import { renderApp, sessionOut, statusOut } from './render';

const ANA = personOut('p-ana', 'Ana', {
  fields: { email: 'ana@x.example', team: 'design', location: 'loc-berlin', joined: '2024-01-01' },
  weeks: [],
});
const BO = personOut('p-bo', 'Bo');
const MANAGER = ['products.people_write', 'products.people_plan', 'products.people_invite'];
const PENDING = {
  id: 'i-1',
  person_id: 'p-ana',
  created_at: '2026-12-01T10:00:00Z',
  expires_at: '2026-12-08T10:00:00Z',
};

function world(person: Person, can: string[], more: Record<string, Handler> = {}) {
  return peopleWorld({
    people: [person],
    can,
    more: {
      'GET /api/v1/principals': (request) =>
        json(
          request.query.getAll('principal').map((principal) => ({
            kind: 'user',
            id: principal.slice('user:'.length),
            name: 'Ana Account',
            known: true,
          })),
        ),
      ...more,
    },
  });
}

const sentTo = (api: ReturnType<typeof world>, method: string, end = '') =>
  api.requests.filter((request) => request.method === method && request.path.endsWith(end));

/** Opens the dialog with a person's details, or with their working week. */
const edit = async (button = 'Edit', title = 'Edit Ana') => {
  const opener = await screen.findByRole('button', { name: button });
  opener.focus();
  fireEvent.click(opener);
  const dialog = await screen.findByRole('dialog', { name: title });
  await within(dialog).findAllByRole(button === 'Edit' ? 'combobox' : 'checkbox');
  return within(dialog);
};
const editWeek = () => edit('Change the week', 'Working week of Ana');
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

describe('a person’s page', () => {
  it('shows a manager what is known of someone, dates and the manager by name, and no form', async () => {
    const ana = { ...ANA, fields: { ...ANA.fields, manager: 'p-bo', skills: ['python', 'german'] } };
    renderApp(
      '/o/a/people/p-ana',
      world(ana, MANAGER, {
        'GET /api/v1/plugins/products/people/{person_id}': (request) =>
          json(request.params.person_id === 'p-bo' ? BO : ana),
      }),
    );
    expect(await screen.findByText('Bo')).toBeTruthy();
    const facts = [...document.querySelectorAll('main dl')][0];
    const said = [...(facts?.querySelectorAll('dt') ?? [])].map((dt) => [
      dt.textContent,
      dt.nextElementSibling?.textContent,
    ]);
    expect(said).toEqual([
      ['Email', 'ana@x.example'],
      ['Team', 'Design'],
      ['Skills', 'Python, German'],
      ['Manager', 'Bo'],
      ['Location', 'Berlin'],
      ['Joined', 'Jan 1, 2024'],
    ]);
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('leads back to the list, as the pages of a group and a project do', async () => {
    renderApp('/o/a/people/p-ana', world(ANA, MANAGER));
    await screen.findByRole('heading', { level: 1, name: 'Ana' });
    const back = within(screen.getByRole('main')).getByRole('link', { name: 'Back to People' });
    expect(back.getAttribute('href')).toBe('/o/a/people');
  });

  it('lets a people manager change a person in a dialog, sending only what changed', async () => {
    const api = world(ANA, MANAGER, {
      'PATCH /api/v1/plugins/products/people/{person_id}': (request) =>
        json({ ...ANA, fields: { ...ANA.fields, ...(request.body as { fields: object }).fields } }),
    });
    renderApp('/o/a/people/p-ana', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Ana' })).toBeTruthy();
    const form = await edit();
    fireEvent.change(form.getByRole('combobox', { name: 'Team' }), { target: { value: 'sales' } });
    fireEvent.change(form.getByRole('combobox', { name: 'Location' }), { target: { value: MUNICH } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sentTo(api, 'PATCH')).toHaveLength(1));
    expect(sentTo(api, 'PATCH')[0]?.body).toEqual({ fields: { team: 'sales', location: MUNICH } });
    expect(await screen.findByText('Saved.')).toBeTruthy();
    await closed();
    // The page has it, and the focus is where the dialog was opened.
    expect(screen.getByText('Sales')).toBeTruthy();
    expect(screen.getByText('Munich')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit' }));
  });

  it('asks before it drops a manager picked in the dialog, which stands in no field of its own', async () => {
    renderApp(
      '/o/a/people/p-ana',
      world(ANA, MANAGER, {
        'GET /api/v1/plugins/products/people': () => json({ items: [BO], next_cursor: null }),
      }),
    );
    const form = await edit();
    fireEvent.change(form.getByRole('combobox', { name: 'Manager' }), { target: { value: 'b' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Bo' }));
    fireEvent.click(await form.findByRole('button', { name: 'Cancel' }));
    expect(await form.findByText('Discard your changes?')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Discard' }));
    await closed();
  });

  it('takes what is picked and typed with a mouse', async () => {
    mouse();
    const api = world(ANA, MANAGER, { 'PATCH /api/v1/plugins/products/people/{person_id}': () => json(ANA) });
    renderApp('/o/a/people/p-ana', api);
    const form = await edit();
    await choose(form.getByRole('combobox', { name: 'Team' }), 'Sales');
    await choose(form.getByRole('combobox', { name: 'Location' }), 'Munich');
    await setDay(form.getByLabelText('Left', { selector: '[role="group"]' }), '2027-03-31');
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sentTo(api, 'PATCH')).toHaveLength(1));
    expect(sentTo(api, 'PATCH')[0]?.body).toEqual({
      fields: { team: 'sales', location: MUNICH, left: '2027-03-31' },
    });
    await closed();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit' }));
  });

  it('shows “Manager” once, and still names both the group and the search in it', async () => {
    renderApp('/o/a/people/p-ana', world(ANA, MANAGER));
    const group = (await edit()).getByRole('group', { name: 'Manager' });
    expect(within(group).getByRole('combobox', { name: 'Manager' })).toBeTruthy();
    const words = within(group).getAllByText('Manager');
    const seen = words.filter((word) => getComputedStyle(word).clipPath !== 'inset(50%)');
    expect([words.length, seen.map((word) => word.tagName)]).toEqual([2, ['LABEL']]);
  });

  it('keeps the organization’s own fields when it is saved before the plugins, and so those fields, are there', async () => {
    const type = personType();
    const badge = { ...type.field_defs[0], key: 'badge', label: 'Badge', type: 'text' } as (typeof type.field_defs)[0];
    const ana = { ...ANA, fields: { ...ANA.fields, badge: 'B-7' } };
    const api = world(ana, MANAGER, {
      'GET /api/v1/plugins': () => new Promise<Response>(() => undefined),
      'GET /api/v1/resource-types': () =>
        json({ items: [{ ...type, field_defs: [...type.field_defs, badge] }], next_cursor: null }),
      'PATCH /api/v1/plugins/products/people/{person_id}': () => json(ana),
    });
    renderApp('/o/a/people/p-ana', api);
    const form = await edit();
    fireEvent.change(form.getByRole('combobox', { name: 'Team' }), { target: { value: 'sales' } });
    expect(form.queryByText('Badge')).toBeNull();
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sentTo(api, 'PATCH')).toHaveLength(1));
    expect(sentTo(api, 'PATCH')[0]?.body).toEqual({ fields: { team: 'sales' } });
  });

  it('shows what the server kept after a save (another manager may have saved meanwhile)', async () => {
    const api = world(ANA, MANAGER, {
      'PATCH /api/v1/plugins/products/people/{person_id}': () =>
        json({ ...ANA, name: 'Ana Maria', fields: { ...ANA.fields, team: 'sales', job_role: 'manager' } }),
    });
    renderApp('/o/a/people/p-ana', api);
    const form = await edit();
    fireEvent.change(form.getByRole('combobox', { name: 'Team' }), { target: { value: 'sales' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Ana Maria' })).toBeTruthy();
    await closed();
    const again = await edit('Edit', 'Edit Ana Maria');
    expect((again.getByRole('combobox', { name: 'Job role' }) as HTMLSelectElement).value).toBe('manager');
  });

  it('names the manager, and offers choosing another under its own label', async () => {
    renderApp(
      '/o/a/people/p-ana',
      world({ ...ANA, fields: { ...ANA.fields, manager: 'p-bo' } }, MANAGER, {
        'GET /api/v1/plugins/products/people/{person_id}': (request) =>
          json(request.params.person_id === 'p-bo' ? BO : { ...ANA, fields: { ...ANA.fields, manager: 'p-bo' } }),
      }),
    );
    const group = (await edit()).getByRole('group', { name: 'Manager' });
    expect(await within(group).findByText('Bo')).toBeTruthy();
    expect(within(group).getByRole('combobox', { name: 'Choose another manager' })).toBeTruthy();
  });

  it('picks a manager from People, never the person themself', async () => {
    const api = world(ANA, MANAGER, {
      'GET /api/v1/plugins/products/people': () => json({ items: [ANA, BO], next_cursor: null }),
      'PATCH /api/v1/plugins/products/people/{person_id}': () => json(ANA),
    });
    renderApp('/o/a/people/p-ana', api);
    const form = await edit();
    fireEvent.change(form.getByRole('combobox', { name: 'Manager' }), { target: { value: 'a' } });
    await screen.findByRole('option', { name: 'Bo' });
    expect(screen.queryByRole('option', { name: 'Ana' })).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: 'Bo' }));
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sentTo(api, 'PATCH')[0]?.body).toEqual({ fields: { manager: 'p-bo' } }));
  });

  it('lets a planner change Team, Job role and Skills only', async () => {
    const api = world(ANA, ['products.people_plan'], {
      'PATCH /api/v1/plugins/products/people/{person_id}': () => json(ANA),
    });
    renderApp('/o/a/people/p-ana', api);
    const form = await edit();
    // The rest is theirs to read, on the page.
    expect(form.queryByRole('combobox', { name: 'Location' })).toBeNull();
    expect(form.queryByRole('textbox')).toBeNull();
    fireEvent.change(form.getByRole('combobox', { name: 'Job role' }), { target: { value: 'engineer' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sentTo(api, 'PATCH')[0]?.body).toEqual({ fields: { job_role: 'engineer' } }));
    await closed();
    expect(screen.queryByRole('heading', { name: 'Working week' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it('shows a member their own page, their week read-only, and no buttons', async () => {
    const own = {
      ...ANA,
      user_id: 'u-alice',
      weeks: [{ from: null, days: { mon: [{ start: '08:00', end: '12:00' }] } }],
    };
    renderApp('/o/a/people/p-ana', world(own as Person, []));
    expect(await screen.findByText('ana@x.example')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Working week' })).toBeTruthy();
    expect(screen.getByText(/08:00/)).toBeTruthy();
    for (const name of ['Edit', 'Change the week', 'Remove', 'Link to an account']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.queryByText('u-alice')).toBeNull(); // never an account id
  });

  it('saves the working week', async () => {
    const api = world(ANA, MANAGER, {
      'PUT /api/v1/plugins/products/people/{person_id}/weeks': (request) =>
        json({ ...ANA, weeks: (request.body as { weeks: unknown }).weeks }),
    });
    renderApp('/o/a/people/p-ana', api);
    expect(await screen.findByText('Their location’s week')).toBeTruthy();
    const form = await editWeek();
    fireEvent.click(form.getByRole('checkbox', { name: 'Their location’s week' }));
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sentTo(api, 'PUT')).toHaveLength(1));
    const sent = sentTo(api, 'PUT')[0]?.body as { weeks: unknown[] } | undefined;
    expect(sent?.weeks.length).toBeGreaterThan(0);
    await closed();
    expect(screen.getByText('The working week was saved.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Change the week' }));
  });

  it('takes a week typed with a mouse, and keeps a time that is only half typed out of it', async () => {
    mouse();
    const api = peopleWorld({
      people: [ANA],
      can: MANAGER,
      more: {
        'GET /api/app/v1/session': () => json(sessionOut({ user: { ...sessionOut().user, locale: 'de-DE' } })),
        'PUT /api/v1/plugins/products/people/{person_id}/weeks': () => json(ANA),
      },
    });
    renderApp('/o/a/people/p-ana', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Woche ändern' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Woche des Standorts' }));
    const monday = within(screen.getByRole('group', { name: 'Montag' }));
    const start = monday.getByLabelText('Beginn');
    const user = userEvent.setup();
    await user.click(within(start).getAllByRole('spinbutton')[0] as HTMLElement);
    await user.keyboard('{Backspace}');
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(start.getAttribute('aria-invalid')).toBe('true'));
    expect(sentTo(api, 'PUT')).toHaveLength(0);
    await setTime(start, '07:30');
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(sentTo(api, 'PUT')).toHaveLength(1));
    const sent = sentTo(api, 'PUT')[0]?.body as { weeks: { days: Record<string, unknown> }[] } | undefined;
    expect(sent?.weeks).toHaveLength(1);
    expect(sent?.weeks[0]?.days.mon).toEqual([{ start: '07:30', end: '17:00' }]);
  });

  it('shows a refused week at its day', async () => {
    const api = world(ANA, MANAGER, {
      'PUT /api/v1/plugins/products/people/{person_id}/weeks': () =>
        refused(422, 'validation_failed', {
          errors: [
            {
              code: 'value.invalid',
              path: ['body', 'weeks', '0', 'days', 'mon', '0', 'end'],
              params: { reason: 'not_after_start' },
            },
          ],
        }),
    });
    renderApp('/o/a/people/p-ana', api);
    const form = await editWeek();
    fireEvent.click(form.getByRole('checkbox', { name: 'Their location’s week' }));
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    const monday = screen.getByRole('group', { name: 'Monday' });
    expect(await within(monday).findByText('The end must be after the start.')).toBeTruthy();
  });

  it('goes back to the location’s week', async () => {
    const api = world(
      { ...ANA, weeks: [{ from: null, days: { mon: [{ start: '08:00', end: '12:00' }] } }] } as Person,
      MANAGER,
      {
        'PUT /api/v1/plugins/products/people/{person_id}/weeks': () => json({ ...ANA, weeks: [] }),
      },
    );
    renderApp('/o/a/people/p-ana', api);
    expect(await screen.findByText('08:00–12:00')).toBeTruthy();
    const form = await editWeek();
    fireEvent.click(form.getByRole('checkbox', { name: 'Their location’s week' }));
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sentTo(api, 'PUT')[0]?.body).toEqual({ weeks: [] }));
    expect(await screen.findByText('Their location’s week')).toBeTruthy();
  });

  it('shows the hours a day Planning counts, which follow a saved week', async () => {
    const api = world({ ...ANA, hours_per_day: 8 }, MANAGER, {
      'PUT /api/v1/plugins/products/people/{person_id}/weeks': (request) =>
        json({ ...ANA, weeks: (request.body as { weeks: unknown }).weeks, hours_per_day: 6 }),
    });
    renderApp('/o/a/people/p-ana', api);
    const section = (await screen.findByRole('heading', { name: 'Working week' })).parentElement as HTMLElement;
    expect(within(section).getByText('Hours a day: 8')).toBeTruthy();
    const form = await editWeek();
    fireEvent.click(form.getByRole('checkbox', { name: 'Their location’s week' }));
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Hours a day: 6')).toBeTruthy();
  });

  it('shows anyone the hours a day where Planning is added, and nothing without it', async () => {
    const { unmount } = renderApp('/o/a/people/p-ana', world({ ...ANA, hours_per_day: 7.5 }, ['products.people_plan']));
    expect(await screen.findByText('Hours a day: 7.5')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Change the week' })).toBeNull();
    unmount();
    renderApp('/o/a/people/p-ana', world({ ...ANA, hours_per_day: null }, MANAGER));
    expect(await screen.findByRole('heading', { name: 'Working week' })).toBeTruthy();
    expect(screen.queryByText(/Hours a day/)).toBeNull();
  });
});

describe('a person’s account', () => {
  it('names the linked account, and unlinks it', async () => {
    const api = world({ ...ANA, user_id: 'u-ana' }, MANAGER, {
      'POST /api/v1/plugins/products/people/{person_id}/unlink': () => json(ANA),
    });
    renderApp('/o/a/people/p-ana', api);
    expect(await screen.findByText('Linked to Ana Account.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }));
    await waitFor(() => expect(sentTo(api, 'POST', '/unlink')).toHaveLength(1));
    expect(await screen.findByRole('button', { name: 'Link to an account' })).toBeTruthy();
    // Unlinked isn't signed out: that is Members' to do, which this person can't open.
    const said = 'Their account isn’t linked to this entry any more. It can still sign in.';
    const status = (await screen.findByText(said)).closest('[role="status"]');
    await waitFor(() => expect(document.activeElement).toBe(status)); // the button that had the focus is gone
    expect(screen.queryByRole('link', { name: 'Open Members' })).toBeNull();
  });

  it('leads whoever administers the organization to Members after unlinking', async () => {
    const api = world({ ...ANA, user_id: 'u-ana' }, MANAGER, {
      'POST /api/v1/plugins/products/people/{person_id}/unlink': () => json(ANA),
      'GET /api/v1/me': () => json({ user: { id: 'u-alice', display_name: 'Alice', groups: [] }, tenant_admin: true }),
    });
    renderApp('/o/a/people/p-ana', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink' }));
    const members = await screen.findByRole('link', { name: 'Open Members' });
    expect(members.getAttribute('href')).toBe('/o/a/admin/members');
  });

  it('links a person to an account picked by name', async () => {
    const api = world({ ...ANA, fields: { ...ANA.fields } }, ['products.people_write'], {
      'GET /api/v1/principals': (request) =>
        json(request.query.get('query') ? [{ kind: 'user', id: 'u-bo', name: 'Bo Account', known: true }] : []),
      'POST /api/v1/plugins/products/people/{person_id}/link': () => refused(409, 'products.account_linked'),
    });
    renderApp('/o/a/people/p-ana', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Link to an account' }));
    const form = within(await screen.findByRole('dialog', { name: 'Link to an account' }));
    fireEvent.click(form.getByRole('button', { name: 'Link' }));
    expect(await form.findByText('Choose an account.')).toBeTruthy();
    fireEvent.change(form.getByRole('combobox', { name: 'Account' }), { target: { value: 'Bo' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Bo Account' }));
    expect(sentTo(api, 'POST', '/link')).toEqual([]);
    fireEvent.click(form.getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(sentTo(api, 'POST', '/link')[0]?.body).toEqual({ user_id: 'u-bo' }));
    const group = form.getByRole('group', { name: 'Account' });
    expect(await within(group).findByText('This account is already linked to another person.')).toBeTruthy();
    api.route('POST /api/v1/plugins/products/people/{person_id}/link', () => json({ ...ANA, user_id: 'u-bo' }));
    fireEvent.click(form.getByRole('button', { name: 'Link' }));
    await closed();
    expect(screen.getByRole('button', { name: 'Unlink' })).toBeTruthy();
  });

  it('hides linking from someone who can’t search accounts, and names no id', async () => {
    renderApp(
      '/o/a/people/p-ana',
      world({ ...ANA, user_id: 'u-ana' }, MANAGER, { 'GET /api/v1/principals': () => refused(403, 'forbidden') }),
    );
    expect(await screen.findByText('Linked to an account.')).toBeTruthy();
    expect(screen.queryByText(/u-ana/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }));
    expect(screen.queryByRole('button', { name: 'Link to an account' })).toBeNull();
  });

  it('says to type a name where an account is searched for, as nothing is listed before', async () => {
    renderApp('/o/a/people/p-ana', world(ANA, MANAGER));
    fireEvent.click(await screen.findByRole('button', { name: 'Link to an account' }));
    const search = within(await screen.findByRole('dialog')).getByRole('combobox');
    expect(search.getAttribute('placeholder')).toBe('Type a name');
  });

  it('warns when the emails differ', async () => {
    renderApp('/o/a/people/p-ana', world({ ...ANA, user_id: 'u-ana', email_differs: true }, MANAGER));
    const said = await screen.findByText('This person’s Email isn’t the email of their account.');
    expect(said.closest('.MuiAlert-root')?.className).toContain('Warning');
  });

  it.each([
    [false, /isn’t verified\. This server sends no email: an instance admin can verify it/],
    [true, /isn’t verified\. They can verify it in their account settings/],
  ])('says without alarm that the same email isn’t verified, and who can (email sent: %s)', async (smtp, text) => {
    const person = { ...ANA, user_id: 'u-ana', email_differs: false, email_unverified: true };
    const api = world(person, MANAGER, { 'GET /api/app/v1/status': () => json(statusOut({ smtp })) });
    renderApp('/o/a/people/p-ana', api);
    const said = await screen.findByText(text);
    expect(said.closest('.MuiAlert-root')?.className).toContain('Info');
    expect(screen.queryByText(/isn’t the email of their account/)).toBeNull();
  });

  it('names an account a second match found', async () => {
    renderApp('/o/a/people/p-ana', world({ ...ANA, link_conflict_user_id: 'u-other' }, MANAGER));
    expect(
      await screen.findByText('An account with this Email is linked to another person already: Ana Account.'),
    ).toBeTruthy();
  });

  it('invites the person, and says why one was skipped', async () => {
    const api = world(ANA, MANAGER, {
      'POST /api/app/v1/organization/people-invitations': () =>
        json({ invited: [], skipped: [{ person_id: 'p-ana', reason: 'invited' }] }),
    });
    renderApp('/o/a/people/p-ana', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Invite' }));
    expect(await screen.findByText('Ana: already invited, or a member.')).toBeTruthy();
    expect(sentTo(api, 'POST', '/people-invitations')[0]?.body).toEqual({ person_ids: ['p-ana'] });
  });

  it('says after inviting, on a server that sends no email, where the link to pass on is', async () => {
    const api = world(ANA, MANAGER, {
      'GET /api/app/v1/status': () => json(statusOut({ smtp: false })),
      'GET /api/v1/me': () => json({ user: { id: 'u-alice', display_name: 'Alice', groups: [] }, tenant_admin: true }),
      'POST /api/app/v1/organization/people-invitations': () =>
        json({ invited: [{ person_id: 'p-ana', invitation_id: 'i-1' }], skipped: [] }),
    });
    renderApp('/o/a/people/p-ana', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Invite' }));
    expect(await screen.findByText(/^Invited\. This server sends no email: .*“New link”/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Members' }).getAttribute('href')).toBe('/o/a/admin/members');
  });

  it('reads out why one was skipped, and says it no longer once the form is saved', async () => {
    const api = world(ANA, MANAGER, {
      'POST /api/app/v1/organization/people-invitations': () =>
        json({ invited: [], skipped: [{ person_id: 'p-ana', reason: 'no_email' }] }),
      'PATCH /api/v1/plugins/products/people/{person_id}': () => json(ANA),
    });
    renderApp('/o/a/people/p-ana', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Invite' }));
    const said = await screen.findByText('Ana has no email address.');
    // A status that can take the focus isn't put in for a screen reader (ui/notice.tsx): this one never gets it.
    expect(said.closest('[role="status"]')?.hasAttribute('tabindex')).toBe(false);
    const form = await edit();
    fireEvent.change(form.getByRole('textbox', { name: 'Email' }), { target: { value: 'ana@new.example' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    expect(screen.queryByText('Ana has no email address.')).toBeNull();
  });

  it('shows a pending invitation, and withdraws it', async () => {
    let pending = [PENDING];
    const api = world(ANA, MANAGER, {
      'GET /api/app/v1/organization/people-invitations': () => json({ items: pending }),
      'DELETE /api/app/v1/organization/people-invitations/{invitation_id}': () => {
        pending = [];
        return new Response(null, { status: 204 });
      },
    });
    renderApp('/o/a/people/p-ana', api);
    expect(await screen.findByText(/Invited on .*, to the Email they had then\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    expect(await screen.findByRole('button', { name: 'Invite' })).toBeTruthy();
  });

  it('says so when the invitation was answered meanwhile, and shows the person as they are now', async () => {
    let accepted = false;
    renderApp(
      '/o/a/people/p-ana',
      world(ANA, MANAGER, {
        'GET /api/v1/plugins/products/people/{person_id}': () => json(accepted ? { ...ANA, user_id: 'u-ana' } : ANA),
        'GET /api/app/v1/organization/people-invitations': () => json({ items: accepted ? [] : [PENDING] }),
        'DELETE /api/app/v1/organization/people-invitations/{invitation_id}': () => {
          accepted = true; // Ana accepted it a moment ago
          return refused(404, 'invitation.not_found');
        },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Withdraw' }));
    expect(await screen.findByText('This invitation was already answered or withdrawn.')).toBeTruthy();
    expect(await screen.findByText('Linked to Ana Account.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Invite' })).toBeNull();
  });
});

describe('removing a person', () => {
  it('deletes one nothing uses, and goes back to the list', async () => {
    const api = world(ANA, MANAGER, {
      'POST /api/v1/plugins/products/people/{person_id}/remove': () => json({ outcome: 'deleted' }),
    });
    const { location } = renderApp('/o/a/people/p-ana', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Ana' }));
    await waitFor(() => expect(location()).toBe('/o/a/people'));
    expect(await screen.findByText('Removed.')).toBeTruthy();
  });

  it('keeps one with bookings as former staff, and says so', async () => {
    renderApp(
      '/o/a/people/p-ana',
      world(ANA, MANAGER, {
        'POST /api/v1/plugins/products/people/{person_id}/remove': () => json({ outcome: 'anonymized' }),
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Ana' }));
    expect(await screen.findByText(/Kept as former staff/)).toBeTruthy();
  });

  it('withdraws a pending invitation first', async () => {
    const api = world(ANA, MANAGER, {
      'GET /api/app/v1/organization/people-invitations': () => json({ items: [PENDING] }),
      'DELETE /api/app/v1/organization/people-invitations/{invitation_id}': () => new Response(null, { status: 204 }),
      'POST /api/v1/plugins/products/people/{person_id}/remove': () => json({ outcome: 'deleted' }),
    });
    renderApp('/o/a/people/p-ana', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Ana' }));
    await waitFor(() => expect(sentTo(api, 'POST', '/remove')).toHaveLength(1));
    const order = api.requests.filter((r) => r.method !== 'GET').map((r) => r.method);
    expect(order).toEqual(['DELETE', 'POST']);
  });

  it('withdraws an invitation the page hasn’t read yet, so it doesn’t outlive the person', async () => {
    let reads = 0;
    const api = world(ANA, MANAGER, {
      'GET /api/app/v1/organization/people-invitations': () => {
        reads += 1;
        return reads === 1 ? new Promise<Response>(() => {}) : json({ items: [PENDING] });
      },
      'DELETE /api/app/v1/organization/people-invitations/{invitation_id}': () => new Response(null, { status: 204 }),
      'POST /api/v1/plugins/products/people/{person_id}/remove': () => json({ outcome: 'deleted' }),
    });
    renderApp('/o/a/people/p-ana', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Ana' }));
    await waitFor(() => expect(sentTo(api, 'POST', '/remove')).toHaveLength(1));
    expect(api.requests.filter((r) => r.method !== 'GET').map((r) => r.method)).toEqual(['DELETE', 'POST']);
  });

  it('removes nobody while the invitations can’t be read, and says so', async () => {
    const api = world(ANA, MANAGER, {
      'GET /api/app/v1/organization/people-invitations': () => refused(500, 'internal'),
      'POST /api/v1/plugins/products/people/{person_id}/remove': () => json({ outcome: 'deleted' }),
    });
    renderApp('/o/a/people/p-ana', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Ana' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(sentTo(api, 'POST', '/remove')).toHaveLength(0);
  });

  it('opens a former person from a link, and says what they are', async () => {
    renderApp('/o/a/people/p-ana', world({ ...ANA, former: true, name: 'Former person' }, MANAGER));
    expect(await screen.findByRole('heading', { level: 1, name: 'Former person' })).toBeTruthy();
    expect(screen.getByText('Former staff')).toBeTruthy();
  });

  it('is the not-found page for anything that isn’t a person', async () => {
    renderApp('/o/a/people/p-nobody', world(ANA, MANAGER));
    expect(await screen.findByText('This isn’t a person in People.')).toBeTruthy();
  });
});

describe('adding a person by hand', () => {
  it('sends what is picked and typed with a mouse, then closes to the list', async () => {
    mouse();
    const api = world(BO, MANAGER, { 'POST /api/v1/plugins/products/people': () => json(ANA, 201) });
    const { location } = renderApp('/o/a/people/new', api);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), { target: { value: 'Ana' } });
    await choose(screen.getByRole('combobox', { name: 'Job role' }), 'Engineer');
    await choose(screen.getByRole('combobox', { name: 'Location' }), 'Munich');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Python' }));
    await setDay(screen.getByLabelText('Joined', { selector: '[role="group"]' }), '2027-01-04');
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(location()).toBe('/o/a/people'));
    expect(sentTo(api, 'POST', '/people')[0]?.body).toEqual({
      name: 'Ana',
      fields: { job_role: 'engineer', location: MUNICH, skills: ['python'], joined: '2027-01-04' },
    });
  });

  it('keeps the reader on the list: its new row has the focus, and the page says who, with the way to them', async () => {
    const api = world(BO, MANAGER, { 'POST /api/v1/plugins/products/people': () => json(ANA, 201) });
    const { location } = renderApp('/o/a/people', api);
    const search = await screen.findByRole('searchbox', { name: 'Search people' });
    const reads = () => api.requests.filter((request) => request.method === 'GET' && request.path === PEOPLE).length;
    await screen.findByRole('link', { name: 'Bo' });
    const before = reads();
    fireEvent.click(await screen.findByRole('link', { name: 'Add a person' }));
    const form = within(await screen.findByRole('dialog', { name: 'Add a person' }));
    expect(location()).toBe('/o/a/people/new');
    fireEvent.change(await form.findByRole('textbox', { name: 'Name' }), { target: { value: 'Ana' } });
    fireEvent.change(form.getByRole('textbox', { name: 'Email' }), { target: { value: 'ana@x.example' } });
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    await closed();
    expect(location()).toBe('/o/a/people');
    expect(sentTo(api, 'POST', PEOPLE)[0]?.body).toMatchObject({ name: 'Ana', fields: { email: 'ana@x.example' } });
    // The same page all along, and nothing read anew.
    expect([search.isConnected, reads()]).toEqual([true, before]);
    const row = screen.getByRole('link', { name: 'Ana' }).closest('tr');
    await waitFor(() => expect(row?.contains(document.activeElement)).toBe(true));
    const said = screen.getByText(/Added Ana\./).closest('[role="status"]') as HTMLElement;
    const link = await within(said).findByRole('link', { name: 'Open their page' });
    expect(link.getAttribute('href')).toBe('/o/a/people/p-ana');
  });

  it('goes back to the button it was opened with, and to the list from an address', async () => {
    const { location, unmount } = renderApp('/o/a/people', world(BO, MANAGER));
    const add = await screen.findByRole('link', { name: 'Add a person' });
    add.focus();
    fireEvent.click(add);
    await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await closed();
    expect([location(), document.activeElement]).toEqual(['/o/a/people', add]);
    unmount();
    const opened = renderApp('/o/a/people/new', world(BO, MANAGER));
    await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await closed();
    expect([opened.location(), opened.how()]).toEqual(['/o/a/people', 'REPLACE']);
    expect(await screen.findByRole('link', { name: 'Bo' })).toBeTruthy();
  });

  it('shows a taken Email at its field', async () => {
    renderApp(
      '/o/a/people/new',
      world(ANA, MANAGER, {
        'POST /api/v1/plugins/products/people': () =>
          refused(422, 'validation_failed', {
            errors: [{ code: 'field.not_unique', path: ['body', 'fields', 'email'], params: {} }],
          }),
      }),
    );
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), { target: { value: 'ana@x.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const email = screen.getByRole('textbox', { name: 'Email' });
    await waitFor(() => expect(email.getAttribute('aria-invalid')).toBe('true'));
  });

  it('is for people managers only, who see no form before it’s known that they are', async () => {
    const late = gate();
    const directory = async () => {
      await late.opened;
      return json({ ready: true, can: [] });
    };
    renderApp('/o/a/people/new', world(ANA, [], { 'GET /api/v1/plugins/products/directory': directory }));
    await screen.findByRole('dialog', { name: 'Add a person' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
    late.open();
    expect(await screen.findByText('Only people managers add people.')).toBeTruthy();
  });
});

/** An answer held back until `open`. */
function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open: () => open() };
}

describe('adding oneself', () => {
  const ME = personOut('p-me', 'Alice');
  const LINK = '/api/v1/plugins/products/people/{person_id}/link';
  const mine = (own: unknown[], more: Record<string, Handler> = {}) =>
    world(ME, MANAGER, {
      'GET /api/v1/resources': (request) =>
        json({ items: request.query.get('user_id') === 'u-alice' ? own : [], next_cursor: null }),
      'POST /api/v1/plugins/products/people': () => json(ME, 201),
      [`POST ${LINK}`]: () => json({ ...ME, user_id: 'u-alice' }),
      ...more,
    });
  const filled = async () => {
    const name = (await screen.findByRole('textbox', { name: 'Name' })) as HTMLInputElement;
    return [name.value, (screen.getByRole('textbox', { name: 'Email' }) as HTMLInputElement).value];
  };

  it('fills in the name and the email, saves nothing by itself, then adds the person with their account', async () => {
    const api = mine([]);
    const { location } = renderApp('/o/a/people/new?me=1', api);
    expect(await screen.findByRole('dialog', { name: 'Add yourself' })).toBeTruthy();
    expect(await filled()).toEqual(['Alice', 'alice@x.example']);
    expect(screen.getByText(/Your account is linked to this entry/)).toBeTruthy();
    expect(sentTo(api, 'POST')).toEqual([]);
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Alice Abel' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(location()).toBe('/o/a/people'));
    expect(sentTo(api, 'POST').map((request) => [request.path, request.body])).toEqual([
      [PEOPLE, { name: 'Alice Abel', fields: { email: 'alice@x.example', location: BERLIN } }],
      [`${PEOPLE}/p-me/link`, { user_id: 'u-alice' }],
    ]);
  });

  it('says on the new person’s page that the account isn’t linked, when it couldn’t be: nobody is added twice', async () => {
    const api = mine([], { [`POST ${LINK}`]: () => refused(409, 'products.account_linked') });
    const { location } = renderApp('/o/a/people/new?me=1', api);
    await filled();
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(location()).toBe('/o/a/people/p-me'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/your account couldn’t be linked/);
    expect(sentTo(api, 'POST', '/people')).toHaveLength(1);
  });

  it('keeps the form with what the server refused, and links nothing', async () => {
    const taken = { code: 'field.not_unique', path: ['body', 'fields', 'email'], params: {} };
    const api = mine([], {
      'POST /api/v1/plugins/products/people': () => refused(422, 'validation_failed', { errors: [taken] }),
    });
    const { location } = renderApp('/o/a/people/new?me=1', api);
    await filled();
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const email = screen.getByRole('textbox', { name: 'Email' });
    await waitFor(() => expect(email.getAttribute('aria-invalid')).toBe('true'));
    expect([location(), sentTo(api, 'POST', '/link')]).toEqual(['/o/a/people/new?me=1', []]);
  });

  it('offers no second entry to someone who is in People', async () => {
    renderApp('/o/a/people/new?me=1', mine([{ id: 'p-me', resource_type_id: 'type-person', name: 'Alice' }]));
    expect(await screen.findByText('You’re in People already.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open your entry' }).getAttribute('href')).toBe('/o/a/people/p-me');
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
  });

  it('adds nobody whose account belongs to something else: it couldn’t be linked', async () => {
    const desk = [{ id: 'r-desk', resource_type_id: 'type-desk', name: 'Desk 4' }];
    const api = mine(desk);
    renderApp('/o/a/people/new?me=1', api);
    expect(await screen.findByText('Your account is linked to “Desk 4” already.')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
    expect(screen.queryByText(/Your account is linked to this entry/)).toBeNull();
    // Who can't change it is told who can, and gets no link to a page that is closed to them.
    expect(screen.getByText(/an organization admin/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Open Desk 4' })).toBeNull();
  });

  it('leads an admin to what their account belongs to', async () => {
    const api = mine([{ id: 'r-desk', resource_type_id: 'type-desk', name: 'Desk 4' }], {
      'GET /api/v1/me': () =>
        json({ user: { id: 'u-alice', display_name: 'Alice', groups: [] }, tenant_admin: true, permissions: null }),
    });
    renderApp('/o/a/people/new?me=1', api);
    const link = await screen.findByRole('link', { name: 'Open Desk 4' });
    expect(link.getAttribute('href')).toBe('/o/a/admin/advanced/resources/r-desk');
  });

  it('says it in German', async () => {
    const api = mine([]);
    api.route('GET /api/app/v1/session', () => json({ ...sessionOut(), user: { ...sessionOut().user, locale: 'de' } }));
    renderApp('/o/a/people/new?me=1', api);
    expect(await screen.findByRole('dialog', { name: 'Sich selbst hinzufügen' })).toBeTruthy();
  });
});
