/**
 * "Book" in the details of a resource, a person's above all: it opens the form of where it books over the details, and
 * no other page. Leave's own for Leave, Planning's own for Planning, the booking form for any other workspace.
 */
import { createRegistry } from '@open-scheduler/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type RefObject, useEffect, useRef } from 'react';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { todayIn } from '../src/admin/zoned';
import { type FakeRequest, type Handler, json } from './fake-api';
import { HR, isDryRun, leave, leaveWorld, RESOURCES } from './leave';
import { OPEN_ROLE, PERSON_RESOURCES, PLAN_STATE, PLANNER, PLANNING_ZONE, planningWorld } from './planning';
import { apiFor, renderApp, sessionOut } from './render';

type Props = Record<string, unknown>;
const seen = vi.hoisted(() => ({ form: {} as Props, timeline: {} as Props, saving: false }));

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  const Timeline = (props: Props) => {
    seen.timeline = props;
    return <div data-testid="timeline" />;
  };
  const BookingForm = (props: Props) => {
    seen.form = props;
    const { ref } = props as { ref?: RefObject<unknown> };
    const field = useRef<HTMLTextAreaElement>(null);
    useEffect(() => {
      // As the element says it.
      const edited = { get: () => field.current?.value !== '' };
      if (ref) ref.current = Object.create(null, { edited, saving: { get: () => seen.saving } });
    }, [ref]);
    return <textarea aria-label="Description" ref={field} />;
  };
  return { Timeline, BookingList: view('list'), BookingForm, Balances: view('balances') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

beforeEach(() => {
  seen.form = {};
  seen.saving = false;
  window.localStorage.clear();
});

const one =
  (resources: readonly { id: string }[]): Handler =>
  ({ params }) =>
    json(resources.find((resource) => resource.id === params.resource_id));

/** The part of the details that is about the workspace called `name`. */
async function sectionOf(name: string): Promise<HTMLElement> {
  await screen.findByText('Nothing booked here in the next 14 days.');
  const main = within(screen.getByRole('main'));
  return main.getByRole('heading', { level: 2, name }).closest('section') as HTMLElement;
}

const buttons = (part: HTMLElement) =>
  within(part)
    .queryAllByRole('button')
    .map((button) => button.textContent);

describe('Leave, in a person’s details', () => {
  const world = (held: string[], more: Record<string, Handler> = {}, people = RESOURCES) =>
    leaveWorld({ held, people, more: { 'GET /api/v1/resources/{resource_id}': one(people), ...more } });
  const section = () => sectionOf('Leave');

  it('records leave for them with Leave’s own form, over the page they were opened on', async () => {
    let sent: FakeRequest | null = null;
    const api = world(HR, {
      'POST /api/v1/bookings': async (request) => {
        const made = leave('p-ben', '2027-02-08', '2027-02-08');
        if (!isDryRun(request)) sent = request;
        return json({ ...made, warnings: [] }, 201);
      },
    });
    const app = renderApp('/o/a/leave/calendar?resource=p-ben', api);
    const details = await screen.findByRole('dialog', { name: 'Ben' });
    fireEvent.click(await within(details).findByRole('button', { name: 'Record leave' }));
    const form = await screen.findByRole('dialog', { name: 'Record leave' });
    expect(app.location()).toBe('/o/a/leave/calendar?resource=p-ben');
    await waitFor(() => expect(within(form).getByRole('combobox', { name: 'For' }).textContent).toContain('Ben'));
    const read = api.requests.filter((request) => request.path.endsWith('/timeline')).length;
    fireEvent.change(within(form).getByLabelText('First day'), { target: { value: '2027-02-08' } });
    fireEvent.click(await within(form).findByRole('button', { name: 'Record leave' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Record leave' })).toBeNull());
    expect((sent as FakeRequest | null)?.body).toMatchObject({ resources: [{ resource_id: 'p-ben' }] });
    // Said there, and what they have next is read again.
    expect(within(details).getByText('Recorded for Ben.')).toBeTruthy();
    await waitFor(() =>
      expect(api.requests.filter((request) => request.path.endsWith('/timeline')).length).toBeGreaterThan(read),
    );
    expect(screen.getByRole('dialog', { name: 'Ben' })).toBe(details);
  });

  it('asks for one’s own leave, and offers nothing in a colleague’s details', async () => {
    const own = renderApp('/o/a/r/p-alice', world(['workspace.view', 'booking.book_own']));
    fireEvent.click(await screen.findByRole('button', { name: 'Request leave' }));
    expect(await screen.findByRole('dialog', { name: 'Request leave' })).toBeTruthy();
    own.unmount();
    renderApp('/o/a/r/p-ben', world(['workspace.view', 'booking.book_own']));
    const part = await section();
    expect(buttons(part)).toEqual([]);
    expect(within(part).queryByRole('link')).toBeNull();
  });

  it('offers nothing for who has left, but does until their last day', async () => {
    const until = (day: string) =>
      RESOURCES.map((person) => (person.id === 'p-ben' ? { ...person, active_until: day } : person));
    const gone = renderApp('/o/a/r/p-ben', world(HR, {}, until('2026-11-30')));
    expect(buttons(await section())).toEqual([]);
    gone.unmount();
    renderApp('/o/a/r/p-ben', world(HR, {}, until('2099-03-31')));
    expect(buttons(await section())).toEqual(['Record leave']);
  });
});

describe('Planning, in a person’s details', () => {
  const ALL = [...PERSON_RESOURCES, OPEN_ROLE];
  const world = (held: string[] | undefined, more: Record<string, Handler> = {}, plan = {}) =>
    planningWorld({
      ...(held ? { held } : {}),
      plan,
      bookings: [],
      more: { 'GET /api/v1/resources/{resource_id}': one(ALL), ...more },
    });
  const ben = PERSON_RESOURCES[1] as (typeof PERSON_RESOURCES)[number];

  it('plans them with Planning’s own form, over the page they were opened on', async () => {
    const app = renderApp(`/o/a/planning?resource=${ben.id}`, world(PLANNER));
    const details = await screen.findByRole('dialog', { name: ben.name });
    fireEvent.click(await within(details).findByRole('button', { name: 'New allocation' }));
    const form = await screen.findByRole('dialog', { name: 'New allocation' });
    expect(form.textContent).toContain(ben.name);
    expect(within(form).queryByRole('combobox', { name: 'Person' })).toBeNull(); // it is theirs
    expect(app.location()).toBe(`/o/a/planning?resource=${ben.id}`);
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New allocation' })).toBeNull());
    expect(screen.getByRole('dialog', { name: ben.name })).toBe(details);
  });

  it('plans an open role too, and says so where no project takes anyone', async () => {
    const app = renderApp(`/o/a/r/${OPEN_ROLE.id}`, world(PLANNER, {}, { projects: [] }));
    fireEvent.click(await screen.findByRole('button', { name: 'New allocation' }));
    const form = await screen.findByRole('dialog', { name: 'New allocation' });
    expect(within(form).queryByRole('button', { name: 'Allocate' })).toBeNull();
    // The way on: the form for a new one over this one, which stays where it is.
    fireEvent.click(within(form).getByRole('button', { name: 'New project' }));
    await screen.findByRole('dialog', { name: 'New project' });
    expect(app.location()).toBe('/o/a/r/r-designer');
  });

  it('tells who may book for others but not plan that a planner can add a project', async () => {
    const held = PLANNER.filter((action) => action.startsWith('workspace.') || action.startsWith('booking.'));
    const plan = { projects: [], can: { ...PLAN_STATE.can, plan: false } };
    renderApp(`/o/a/r/${ben.id}`, world(held, {}, plan));
    fireEvent.click(await screen.findByRole('button', { name: 'New allocation' }));
    const form = within(await screen.findByRole('dialog', { name: 'New allocation' }));
    expect(form.getByText('No project takes allocations: a planner can add one under Projects.')).toBeTruthy();
    expect(form.queryByRole('link', { name: 'New project' })).toBeNull();
  });

  it('offers no closed role, whose last day is the one it was closed on', async () => {
    const today = todayIn(PLANNING_ZONE);
    const closed = { ...OPEN_ROLE, active_until: today };
    renderApp(`/o/a/r/${closed.id}`, world(PLANNER, { 'GET /api/v1/resources/{resource_id}': one([closed]) }));
    expect(buttons(await sectionOf('Planning'))).toEqual([]);
    cleanup();
    const leaves = { ...ben, active_until: today };
    renderApp(`/o/a/r/${ben.id}`, world(PLANNER, { 'GET /api/v1/resources/{resource_id}': one([leaves]) }));
    expect(buttons(await sectionOf('Planning'))).toEqual(['New allocation']);
  });

  it('offers a member nothing in their own details either', async () => {
    renderApp(`/o/a/r/${PERSON_RESOURCES[0]?.id}`, world(['workspace.view', 'booking.book_own']));
    expect(buttons(await sectionOf('Planning'))).toEqual([]);
  });

  it('offers nothing to who may not plan', async () => {
    renderApp(
      `/o/a/r/${ben.id}`,
      world(['workspace.view', 'booking.book_own'], {}, { can: { ...PLAN_STATE.can, plan: false } }),
    );
    const part = await sectionOf('Planning');
    expect(buttons(part)).toEqual([]);
    expect(within(part).queryByRole('link')).toBeNull();
  });
});

describe('any other workspace, in a resource’s details', () => {
  const LAB = {
    id: 'w-1',
    name: 'Lab A',
    time_zone: 'Europe/Berlin',
    description: '',
    metadata: {},
    external_id: null,
  };
  const THING = { id: 'r-1', name: 'Microscope 1', resource_type_id: 'rt-1', capacity: 1, fields: {} };
  const world = () =>
    apiFor(sessionOut(), undefined, {
      'GET /api/v1/notices/count': () => json({ unread: 0 }),
      'GET /api/v1/resources/{resource_id}': () => json(THING),
      'GET /api/v1/resource-types/{resource_type_id}': () => json({ id: 'rt-1', name: 'Device', field_defs: [] }),
      'GET /api/v1/workspaces': () => json({ items: [LAB], next_cursor: null, actions: { 'w-1': ['book'] } }),
      'GET /api/v1/workspaces/{workspace_id}': () => json(LAB),
      'GET /api/v1/workspaces/{workspace_id}/timeline': () =>
        json({
          ...{ workspace: LAB, nodes: [], resources: [THING], resource_types: [], booking_types: [], bookings: [] },
          ...{ private_bookings: [], others: [], other_booking_types: [], other_workspaces: [], busy: [] },
          ...{ non_working: [], blocked_periods: [] },
        }),
      'GET /api/v1/bookings': () => json({ items: [], next_cursor: null, users: [] }),
      'GET /api/v1/quotas': () => json({ items: [], next_cursor: null }),
    });
  const tell = (prop: string, detail: object) =>
    act(() => (seen.form[prop] as (event: Event) => void)(new CustomEvent(prop, { detail })));

  it('opens its booking form with the resource picked, and says so when it is booked', async () => {
    const api = world();
    const app = renderApp('/o/a/r/r-1', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Book in Lab A' }));
    await screen.findByRole('dialog', { name: 'New booking' });
    expect(app.location()).toBe('/o/a/r/r-1');
    expect(seen.form).toMatchObject({ workspace: 'w-1', apiBase: '/api', resources: ['r-1'] });
    const read = api.requests.filter((request) => request.path.endsWith('/timeline')).length;
    tell('onBookingSaved', { booking: { status: 'requested' }, warnings: [], created: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Requested.')).toBeTruthy();
    await waitFor(() =>
      expect(api.requests.filter((request) => request.path.endsWith('/timeline')).length).toBeGreaterThan(read),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Book in Lab A' }));
    await screen.findByRole('dialog', { name: 'New booking' });
    expect(screen.queryByText('Requested.')).toBeNull();
    tell('onBookingSaved', { booking: { status: 'confirmed' }, warnings: [], created: true });
    expect(await screen.findByText('Booked.')).toBeTruthy();
  });

  it('says “Requested.” of a repeating one that waits, “Booked.” of one that doesn’t', async () => {
    renderApp('/o/a/r/r-1', world());
    for (const [statuses, said] of [
      [['confirmed', 'requested'], 'Requested.'],
      [['confirmed', 'confirmed'], 'Booked.'],
    ] as const) {
      fireEvent.click(await screen.findByRole('button', { name: 'Book in Lab A' }));
      await screen.findByRole('dialog', { name: 'New booking' });
      tell('onSeriesSaved', { series: { bookings: statuses.map((status) => ({ status })) }, created: true });
      expect(await screen.findByText(said)).toBeTruthy();
    }
  });

  it.each(['Escape', 'its close button', 'the form’s own', 'Back'])(
    'asks before what was entered goes with %s, and leaves the details open',
    async (way) => {
      window.history.replaceState(null, '', '/o/a/w/w-1');
      const api = world();
      render(
        <BrowserRouter>
          <App fetchImpl={api.fetch} plugins={{ registry: createRegistry() }} />
        </BrowserRouter>,
      );
      await screen.findByTestId('timeline');
      const name = new CustomEvent('os-open-resource', { detail: { resource: 'r-1' } });
      await act(async () => (seen.timeline.onOpenResource as (event: Event) => void)(name));
      const details = await screen.findByRole('dialog', { name: 'Microscope 1' });
      const button = await within(details).findByRole('button', { name: 'Book in Lab A' });
      const leave = async (dialog: HTMLElement) => {
        if (way === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' });
        else if (way === 'Back') await act(async () => window.history.back());
        else if (way === 'its close button') fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
        else tell('onClose', {});
      };
      // Nothing entered: it closes, and nothing else does.
      fireEvent.click(button);
      await leave(await screen.findByRole('dialog', { name: 'New booking' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New booking' })).toBeNull());
      fireEvent.click(button);
      const form = await screen.findByRole('dialog', { name: 'New booking' });
      fireEvent.input(within(form).getByLabelText('Description'), { target: { value: 'For the course' } });
      await leave(form);
      fireEvent.click(await within(form).findByRole('button', { name: 'Keep editing' }));
      expect((within(form).getByLabelText('Description') as HTMLTextAreaElement).value).toBe('For the course');
      await leave(form);
      fireEvent.click(await within(form).findByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New booking' })).toBeNull());
      expect(screen.getByRole('dialog', { name: 'Microscope 1' })).toBe(details);
      expect(window.location.search).toContain('resource=r-1');
    },
  );

  it('stays while what was entered is saved, and goes once it is', async () => {
    renderApp('/o/a/r/r-1', world());
    fireEvent.click(await screen.findByRole('button', { name: 'Book in Lab A' }));
    const form = await screen.findByRole('dialog', { name: 'New booking' });
    fireEvent.input(within(form).getByLabelText('Description'), { target: { value: 'For the course' } });
    seen.saving = true;
    fireEvent.keyDown(form, { key: 'Escape' });
    fireEvent.click(within(form).getByRole('button', { name: 'Close' }));
    expect(within(form).queryByRole('group', { name: 'Discard your changes?' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'New booking' })).toBe(form);
    seen.saving = false;
    tell('onBookingSaved', { booking: { status: 'confirmed' }, warnings: [], created: true });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New booking' })).toBeNull());
    expect(await screen.findByText('Booked.')).toBeTruthy();
  });

  it('asks before Back leads to another page, and goes there once it may', async () => {
    window.history.replaceState(null, '', '/o/a/r/r-1');
    const api = world();
    render(
      <BrowserRouter>
        <App fetchImpl={api.fetch} plugins={{ registry: createRegistry() }} />
      </BrowserRouter>,
    );
    await screen.findByRole('button', { name: 'Book in Lab A' });
    fireEvent.click(screen.getAllByRole('link').find((link) => link.getAttribute('href') === '/o/a/w/w-1') as Element);
    await screen.findByTestId('timeline');
    fireEvent.click(screen.getByRole('button', { name: 'New booking' }));
    const form = await screen.findByRole('dialog', { name: 'New booking' });
    fireEvent.input(within(form).getByLabelText('Description'), { target: { value: 'For the course' } });
    await act(async () => window.history.back());
    fireEvent.click(await within(form).findByRole('button', { name: 'Discard' }));
    await screen.findByRole('button', { name: 'Book in Lab A' });
    expect(window.location.pathname).toBe('/o/a/r/r-1');
    expect(screen.queryByRole('dialog', { name: 'New booking' })).toBeNull();
  });

  it('closes without booking', async () => {
    renderApp('/o/a/r/r-1', world());
    fireEvent.click(await screen.findByRole('button', { name: 'Book in Lab A' }));
    await screen.findByRole('dialog', { name: 'New booking' });
    tell('onClose', {});
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText('Booked.')).toBeNull();
  });
});
