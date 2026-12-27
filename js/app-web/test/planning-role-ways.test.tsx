/**
 * The ways to the open roles from the rest of the Schedule (M10 spec §7.1, §7.2): "Add an open role" beside the title
 * opens its dialog, and the form of an open role's allocation to swapping a person in.
 */
import type { Booking } from '@open-scheduler/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from './admin';
import { json } from './fake-api';
import { ALLOCATIONS, MEMBER, OPEN_ROLE, PLAN_STATE, PLANNER, type PlanningWorld, planningWorld } from './planning';
import { renderApp } from './render';

const seen: { props: Record<string, unknown> } = { props: {} };
vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return {
    Timeline: (props: Record<string, unknown>) => {
      seen.props = props;
      return <div data-testid="timeline" />;
    },
    BookingList: view('list'),
    BookingForm: view('form'),
    Balances: view('balances'),
  };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

beforeEach(() => {
  seen.props = {};
  window.localStorage.clear();
});

const of = (resource: string) =>
  ALLOCATIONS.find((booking) => booking.resources[0]?.resource_id === resource) as Booking;

async function schedule(options: PlanningWorld = {}) {
  renderApp('/o/a/planning', planningWorld({ held: PLANNER, ...options }));
  await screen.findByTestId('timeline');
}

/** Clicks the bar of `booking`: one in the shadow of `element`, if given, which holds the focus there. */
async function click(booking: Booking, element = document.createElement('div')) {
  const event = new CustomEvent('os-booking-click', { detail: { booking, allowed: ['update', 'delete'] } });
  const told = (sent: Event) => (seen.props.onBookingClick as (event: Event) => void)(sent);
  element.addEventListener('os-booking-click', told, { once: true });
  act(() => void element.dispatchEvent(event));
  return within(await screen.findByRole('dialog', { name: 'Change allocation' }));
}

/** The buttons beside the title: those of the page that stand outside the open roles' own part. */
const beside = () =>
  screen
    .getAllByRole('button', { name: /^(New allocation|Add an open role)$/ })
    .filter((button) => !button.closest('section'));

describe('“Add an open role” beside the title', () => {
  it('opens the dialog, and shows the new role below the timeline', async () => {
    const roles = [...PLAN_STATE.roles];
    const made = { id: 'r-new', name: 'QA engineer', capacity: 8, active_until: null, node_id: 'n-new' };
    await schedule({
      more: {
        'GET /api/v1/plugins/products/planning': () => json({ ...PLAN_STATE, roles }),
        'POST /api/v1/plugins/products/planning/roles': () => {
          roles.push(made);
          return json(made, 201);
        },
      },
    });
    // The main button at the end, as on every page.
    expect(beside().map((button) => button.textContent)).toEqual(['Add an open role', 'New allocation']);
    fireEvent.click(beside()[0] as HTMLElement);
    const dialog = within(await screen.findByRole('dialog', { name: 'Add an open role' }));
    await waitFor(() => expect(document.activeElement).toBe(dialog.getByLabelText('Name')));
    fireEvent.change(dialog.getByLabelText('Name'), { target: { value: 'QA engineer' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }));
    const row = (await screen.findByText('QA engineer')).closest('li');
    await waitFor(() => expect(row?.contains(document.activeElement)).toBe(true));
  });

  it('is there for who may arrange open roles, without planning anyone', async () => {
    await schedule({ held: MEMBER, can: { roles: true } });
    expect(beside().map((button) => button.textContent)).toEqual(['Add an open role']);
    expect(screen.queryByText(/^Draw days on a person’s row/)).toBeNull();
  });

  it('isn’t there for a team member, nor while nobody is in People', async () => {
    await schedule({ held: MEMBER });
    expect(screen.queryByRole('button', { name: 'Add an open role' })).toBeNull();
  });

  it('isn’t there while nobody is in People: adding people comes first', async () => {
    renderApp(
      '/o/a/planning',
      planningWorld({
        held: PLANNER,
        own: [],
        plan: { roles: [] },
        more: {
          'GET /api/v1/resources': () => page([]),
          'GET /api/v1/plugins/products/directory': () => json({ ready: true, can: ['products.people_write'] }),
        },
      }),
    );
    await screen.findByText('No one is in People yet.');
    await screen.findByRole('region', { name: 'Open roles' });
    expect(screen.getAllByRole('button', { name: 'Add an open role' })).toHaveLength(1);
  });
});

describe('an open role’s allocation', () => {
  it('leads to swapping a person into the role', async () => {
    await schedule();
    const dialog = await click(of(OPEN_ROLE.id));
    fireEvent.click(dialog.getByRole('button', { name: 'Swap in a person' }));
    expect(await screen.findByRole('dialog', { name: 'Swap a person into Senior designer' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Change allocation' })).toBeNull());
  });

  it('asks before that drops what was entered', async () => {
    await schedule();
    const dialog = await click(of(OPEN_ROLE.id));
    const note = dialog.getByLabelText('Note') as HTMLTextAreaElement;
    fireEvent.change(note, { target: { value: 'Until Cleo is back' } });
    const swap = () => fireEvent.click(dialog.getByRole('button', { name: 'Swap in a person' }));
    swap();
    expect(dialog.getByText('Discard your changes?')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Keep editing' }));
    expect(note.value).toBe('Until Cleo is back');
    swap();
    fireEvent.click(dialog.getByRole('button', { name: 'Discard' }));
    expect(await screen.findByRole('dialog', { name: 'Swap a person into Senior designer' })).toBeTruthy();
  });

  it('says who took over at the top, where its answers stand, and gives the focus back to the bar', async () => {
    const answer = { moved: ['a-role'], split: [], left: [], warnings: [] };
    await schedule({
      more: { 'POST /api/v1/plugins/products/planning/roles/{role_id}/swap': () => json(answer) },
    });
    const element = document.body.appendChild(document.createElement('div'));
    const bar = document.createElement('button');
    element.attachShadow({ mode: 'open' }).append(bar);
    const swap = async () => {
      bar.focus();
      const dialog = await click(of(OPEN_ROLE.id), element);
      fireEvent.click(dialog.getByRole('button', { name: 'Swap in a person' }));
      return within(await screen.findByRole('dialog', { name: 'Swap a person into Senior designer' }));
    };

    let dialog = await swap();
    await waitFor(() => expect(element.shadowRoot?.activeElement).not.toBe(bar));
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(element.shadowRoot?.activeElement).toBe(bar);

    dialog = await swap();
    await dialog.findByRole('option', { name: 'Ben' });
    fireEvent.change(dialog.getByLabelText('Person'), { target: { value: 'p-ben' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Swap' }));
    const said = await screen.findByText('Ben took over 1 allocation of Senior designer.');
    expect(said.closest('section')).toBeNull(); // not in the open roles, below the timeline
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(element.shadowRoot?.activeElement).toBe(bar);
    element.remove();
  });

  it('a closed role’s doesn’t: a person is swapped into an open one only', async () => {
    const roles = PLAN_STATE.roles.map((role) => ({ ...role, active_until: '2027-01-31' }));
    await schedule({ plan: { roles } });
    const dialog = await click(of(OPEN_ROLE.id));
    expect(dialog.queryByRole('button', { name: 'Swap in a person' })).toBeNull();
  });

  it('a person’s doesn’t', async () => {
    await schedule();
    const dialog = await click(of('p-alice'));
    expect(dialog.queryByRole('button', { name: 'Swap in a person' })).toBeNull();
  });
});
