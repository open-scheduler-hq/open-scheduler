/**
 * Changing an allocation on Resource planning (M10 spec §7.1, §7.2) in the product's own form: what it shows of the
 * allocation, that only what changed is sent, with the version it opened with, that the check asks about the change
 * (the allocation's own time doesn't count against it), and removing it.
 */
import type { Booking, BookingAction, BookingPatch } from '@open-scheduler/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from './admin';
import { chosen } from './controls';
import { type FakeRequest, json, refused } from './fake-api';
import {
  APOLLO,
  allocation,
  BOREALIS,
  COSMOS,
  expectPlanningWords,
  midnight,
  OPEN_ROLE,
  PLAN_STATE,
  PLANNER,
  type PlanningWorld,
  planningWorld,
  projectOut,
  RESOURCES,
} from './planning';
import { renderApp } from './render';
import { ALL_WAYS, expectAsks, expectCloses, expectInFoot } from './ways-out';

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

const ZONE = process.env.TZ;

/** Seen from Los Angeles: the days are the plan's, in Berlin. */
beforeEach(() => {
  process.env.TZ = 'America/Los_Angeles';
  seen.props = {};
  window.localStorage.clear();
});
afterEach(() => {
  process.env.TZ = ZONE;
});

const PATCH = 'PATCH /api/v1/bookings/{booking_id}';
const isDryRun = (request: FakeRequest) => request.query.get('dry_run') === 'true';
const patches = (api: ReturnType<typeof planningWorld>, dry: boolean) =>
  api.requests.filter((request) => request.method === 'PATCH' && isDryRun(request) === dry);
const value = (element: HTMLElement) => (element as HTMLInputElement).value;

/** Alice on Apollo, 6 h a day from Monday 8 to Friday 12 March, version 4, with a note. */
const ALICES = allocation('p-alice', APOLLO.id, '2027-03-08', '2027-03-13', 6, {
  id: 'a-1',
  version: 4,
  description: 'Kick-off',
  booked_for: 'u-alice',
});

/** The form for `booking`, opened by a click on the Schedule. */
async function change(
  booking: Booking,
  options: PlanningWorld & { answer?: (request: FakeRequest) => Response; allowed?: BookingAction[] } = {},
) {
  const { answer, allowed = ['update', 'delete'], ...more } = options;
  const api = planningWorld({
    held: PLANNER,
    ...more,
    more: {
      [PATCH]: (request) =>
        (isDryRun(request) ? undefined : answer?.(request)) ?? json({ ...booking, warnings: [], usage: [] }),
      ...more.more,
    },
  });
  renderApp('/o/a/planning', api);
  await screen.findByTestId('timeline');
  const event = new CustomEvent('os-booking-click', { detail: { booking, allowed } });
  act(() => (seen.props.onBookingClick as (event: Event) => void)(event));
  const element = await screen.findByRole('dialog');
  return { api, element, dialog: within(element) };
}

describe('the form of an allocation', () => {
  it('shows whom it’s for, the project, the days in the plan’s zone, how much, and the note', async () => {
    const { element, dialog } = await change({ ...ALICES, tentative: true });
    expect(dialog.getByRole('heading', { name: 'Change allocation' })).toBeTruthy();
    expect(chosen(dialog.getByLabelText('Person'))).toBe('Alice');
    expect(chosen(dialog.getByLabelText('Project'))).toBe('Apollo');
    expect(value(dialog.getByLabelText('First day'))).toBe('2027-03-08');
    expect(value(dialog.getByLabelText('Last day'))).toBe('2027-03-12');
    expect(value(dialog.getByLabelText('Hours a day'))).toBe('6');
    expect((dialog.getByLabelText(/^Tentative/) as HTMLInputElement).checked).toBe(true);
    expect(value(dialog.getByLabelText('Note'))).toBe('Kick-off');
    expectPlanningWords(element, 'en');
  });

  it('keeps a project that takes no new allocations, and a person who has left, as choices', async () => {
    const projects = [projectOut(APOLLO, 'c-acme', null, { archived: true }), ...PLAN_STATE.projects.slice(1)];
    const people = RESOURCES.map((one) => (one.id === 'p-alice' ? { ...one, active_until: '2020-01-31' } : one));
    const { dialog } = await change(ALICES, {
      plan: { projects },
      more: {
        'GET /api/v1/resources': (request) => {
          const type = request.query.get('resource_type_id');
          return page(people.filter((one) => (type ? one.resource_type_id === type : one.user_id === 'u-alice')));
        },
      },
    });
    expect(chosen(dialog.getByLabelText('Project'))).toBe('Apollo');
    expect(chosen(dialog.getByLabelText('Person'))).toBe('Alice');
  });

  it('in German', async () => {
    const { element, dialog } = await change(ALICES, { language: 'de' });
    expect(dialog.getByRole('heading', { name: 'Zuteilung ändern' })).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Änderungen speichern' })).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Zuteilung entfernen' })).toBeTruthy();
    expectPlanningWords(element, 'de');
  });
});

describe('saving a change', () => {
  it('sends only what changed, with the version it opened with', async () => {
    const { api, dialog } = await change(ALICES);
    fireEvent.change(dialog.getByLabelText('Last day'), { target: { value: '2027-03-11' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [request] = patches(api, false);
    expect(request?.params.booking_id).toBe('a-1');
    expect(request?.headers.get('If-Match')).toBe('"4"');
    expect(request?.body).toEqual({ start: midnight('2027-03-08'), end: midnight('2027-03-12') });
  });

  it('gives it to another person, for their account, and to an open role for nobody’s', async () => {
    const { api, dialog } = await change(ALICES);
    fireEvent.change(dialog.getByLabelText('Person'), { target: { value: 'p-ben' } });
    // The hours stay what they are: nobody typed them for Ben, but they are the allocation's.
    expect(value(dialog.getByLabelText('Hours a day'))).toBe('6');
    await waitFor(() =>
      expect(patches(api, true).at(-1)?.body).toEqual({
        resources: [{ resource_id: 'p-ben', amount: 6 }],
        booked_for: 'u-ben',
      }),
    );
    fireEvent.change(dialog.getByLabelText('Person'), { target: { value: OPEN_ROLE.id } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(patches(api, false)).toHaveLength(1));
    expect(patches(api, false)[0]?.body).toEqual({
      resources: [{ resource_id: OPEN_ROLE.id, amount: 6 }],
      booked_for: null,
    });
  });

  it('changes the project, the hours, tentative and the note; an emptied note is none', async () => {
    const { api, dialog } = await change(ALICES);
    fireEvent.change(dialog.getByLabelText('Project'), { target: { value: BOREALIS.id } });
    // Borealis is tentative: that is where new allocations start, not what this one was.
    expect((dialog.getByLabelText(/^Tentative/) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(dialog.getByLabelText(/^Tentative/));
    fireEvent.change(dialog.getByLabelText('Hours a day'), { target: { value: '4' } });
    fireEvent.change(dialog.getByLabelText('Note'), { target: { value: ' ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(patches(api, false)).toHaveLength(1));
    expect(patches(api, false)[0]?.body).toEqual({
      booking_type_id: BOREALIS.id,
      resources: [{ resource_id: 'p-alice', amount: 4 }],
      tentative: true,
      description: null,
    } satisfies BookingPatch);
  });

  it('sends nothing when nothing changed, and says so', async () => {
    const { api, dialog } = await change(ALICES);
    fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Nothing changed.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(patches(api, false)).toEqual([]);
  });

  it('asks the dry run about the change of this allocation, never about a new one', async () => {
    const { api, dialog } = await change(ALICES);
    await waitFor(() => expect(patches(api, true)).toHaveLength(1));
    expect(patches(api, true)[0]?.body).toEqual({});
    fireEvent.change(dialog.getByLabelText('Hours a day'), { target: { value: '8' } });
    await waitFor(() => expect(patches(api, true)).toHaveLength(2));
    expect(patches(api, true)[1]?.params.booking_id).toBe('a-1');
    expect(patches(api, true)[1]?.body).toEqual({ resources: [{ resource_id: 'p-alice', amount: 8 }] });
    expect(api.requests.filter((request) => request.method === 'POST')).toEqual([]);
  });

  it('says a refusal in the form', async () => {
    const answer = () => refused(403, 'booking.refused', { params: { resource_name: 'Alice' } });
    const { dialog } = await change(ALICES, { answer });
    fireEvent.change(dialog.getByLabelText('Hours a day'), { target: { value: '8' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    expect((await dialog.findByRole('alert')).textContent).toBe('You can’t plan Alice.');
  });

  it.each(['change', 'removal'] as const)(
    'removed by someone else meanwhile: a %s says so on the page',
    async (what) => {
      const gone = () => refused(404, 'not_found');
      const { dialog } = await change(ALICES, { answer: gone, more: { 'DELETE /api/v1/bookings/{booking_id}': gone } });
      if (what === 'change') {
        fireEvent.change(dialog.getByLabelText('Hours a day'), { target: { value: '8' } });
        fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
      } else {
        fireEvent.click(dialog.getByRole('button', { name: 'Remove allocation' }));
        fireEvent.click(dialog.getByRole('button', { name: 'Yes, remove it' }));
      }
      expect(await screen.findByText('Someone else removed this allocation in the meantime.')).toBeTruthy();
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );

  it('changed by someone else meanwhile: says so on the page, which reads it again', async () => {
    const { dialog } = await change(ALICES, { answer: () => refused(412, 'booking.stale') });
    fireEvent.change(dialog.getByLabelText('Hours a day'), { target: { value: '8' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findByText(
        'Someone else changed this allocation in the meantime. The page now shows the latest state.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('what was changed', () => {
  it.each(ALL_WAYS)('is nothing yet in the form as it opens: %s closes it', async (way) => {
    const { element } = await change(ALICES);
    await expectCloses(element, way);
  });

  it('isn’t dropped without a question', async () => {
    const { element, dialog } = await change(ALICES);
    fireEvent.change(dialog.getByLabelText('Person'), { target: { value: 'p-ben' } });
    await expectAsks(element);
    expect(value(dialog.getByLabelText('Person'))).toBe('p-ben');
  });
});

describe('removing it', () => {
  it('is offered to who may', async () => {
    const { dialog } = await change(allocation('p-cleo', COSMOS.id, '2027-03-08', '2027-03-13', 2), {
      allowed: ['update'],
    });
    expect(dialog.getByRole('button', { name: 'Save changes' })).toBeTruthy();
    expect(dialog.queryByRole('button', { name: 'Remove allocation' })).toBeNull();
  });

  it('asks first, and says a refusal in the form', async () => {
    const { api, dialog } = await change(ALICES, {
      more: { 'DELETE /api/v1/bookings/{booking_id}': () => refused(403, 'forbidden') },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Remove allocation' }));
    expect(api.requests.some((request) => request.method === 'DELETE')).toBe(false);
    fireEvent.click(dialog.getByRole('button', { name: 'Yes, remove it' }));
    const said = await dialog.findByRole('alert');
    expectInFoot(screen.getByRole('dialog'), 'Save changes', 'Cancel', 'Remove allocation');
    // It stands over the fields, which may have been scrolled away from.
    await waitFor(() => expect(document.activeElement).toBe(said));
  });

  it.each([
    {
      language: 'en',
      question: 'Alice is then no longer planned on Apollo on these days.',
      foot: ['Save changes', 'Cancel', 'Remove allocation'],
      answers: ['Yes, remove it', 'Keep it'],
    },
    {
      language: 'de',
      question: 'Alice ist an diesen Tagen dann nicht mehr für Apollo eingeplant.',
      foot: ['Änderungen speichern', 'Abbrechen', 'Zuteilung entfernen'],
      answers: ['Ja, entfernen', 'Behalten'],
    },
  ] as const)('asks in the place of the other buttons ($language)', async ({ language, question, foot, answers }) => {
    const { element, dialog } = await change(ALICES, { language });
    const [, , remove] = foot;
    fireEvent.click(dialog.getByRole('button', { name: remove }));
    const asked = within(dialog.getByRole('group', { name: question }));
    expect(asked.getAllByRole('button').map((button) => button.textContent)).toEqual(answers);
    expectInFoot(element, ...answers);
    for (const name of foot) expect(dialog.queryByRole('button', { name }), name).toBeNull();
    fireEvent.click(asked.getByRole('button', { name: answers[1] }));
    for (const name of foot) expect(dialog.getByRole('button', { name }), name).toBeTruthy();
    expect(document.activeElement).toBe(dialog.getByRole('button', { name: remove }));
  });

  it('stays at hand under the fields, at the other end from saving, and the two never run at once', async () => {
    const answers: ((response: Response) => void)[] = [];
    const waits = () => new Promise<Response>((answer) => answers.push(answer));
    const { element, dialog } = await change(ALICES, { more: { 'DELETE /api/v1/bookings/{booking_id}': waits } });
    expectInFoot(element, 'Save changes', 'Cancel', 'Remove allocation');
    const off = (name: string) => (dialog.getByRole('button', { name }) as HTMLButtonElement).disabled;
    expect(off('Save changes')).toBe(false);
    fireEvent.click(dialog.getByRole('button', { name: 'Remove allocation' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Yes, remove it' }));
    expect([off('Save changes'), off('Remove allocation')]).toEqual([true, true]);
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => answers[0]?.(refused(403, 'forbidden')));
    await waitFor(() => expect([off('Save changes'), off('Remove allocation')]).toEqual([false, false]));
  });

  it('asks nothing about what was entered: it goes with the allocation', async () => {
    const { dialog } = await change(ALICES, {
      more: { 'DELETE /api/v1/bookings/{booking_id}': () => new Response(null, { status: 204 }) },
    });
    fireEvent.change(dialog.getByLabelText('Note'), { target: { value: 'Moved' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Remove allocation' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Yes, remove it' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText(/^Removed|removed/)).toBeTruthy();
  });
});
