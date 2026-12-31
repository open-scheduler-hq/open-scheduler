/**
 * Allocating on Resource planning (M10 spec §7.1, §7.2): the dialog a planner's draw on the Schedule opens. The
 * projects that take allocations, by client; the days in the plan's zone; hours a day or percent of the person's day;
 * tentative; what the dry run says, as sentences (the hours the budget counts, over 100%, away, over the budget); the
 * allocation it saves; a refusal as a sentence; Planning's words.
 */
import type { Schemas } from '@open-scheduler/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from './admin';
import { choose, chosen, dayOf, mouse, setDay } from './controls';
import { type FakeRequest, json, refused } from './fake-api';
import {
  APOLLO,
  allocation,
  awayOn,
  BOREALIS,
  COSMOS,
  expectPlanningWords,
  midnight,
  OPEN_ROLE,
  PLAN_STATE,
  PLANNER,
  type PlanningWorld,
  type ProjectOut,
  planningWorld,
  projectOut,
  RESOURCES,
} from './planning';
import { renderApp } from './render';
import { ALL_WAYS, expectAsks, expectCloses, expectInFoot } from './ways-out';

type BookingWrite = Schemas['BookingWrite'];
type BookingIn = Schemas['BookingIn'];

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

/** Seen from Los Angeles: the dialog's days and the dry run's times are the plan's, in Berlin. */
beforeEach(() => {
  process.env.TZ = 'America/Los_Angeles';
  seen.props = {};
  window.localStorage.clear();
});
afterEach(() => {
  process.env.TZ = ZONE;
});

const isDryRun = (request: FakeRequest) => request.query.get('dry_run') === 'true';
const sent = (api: ReturnType<typeof planningWorld>) =>
  api.requests.filter(
    (request) => request.method === 'POST' && request.path === '/api/v1/bookings' && !isDryRun(request),
  );
const dryRuns = (api: ReturnType<typeof planningWorld>) =>
  api.requests.filter(
    (request) => request.method === 'POST' && request.path === '/api/v1/bookings' && isDryRun(request),
  );

/** The answer to a booking (its dry run's, by default saying nothing), from what was asked. */
function answered(request: FakeRequest, more: Partial<BookingWrite> = {}): BookingWrite {
  const body = request.body as BookingIn;
  return {
    ...allocation(body.resources[0]?.resource_id ?? '', body.booking_type_id, '2027-03-15', '2027-03-18', 4),
    start: body.start,
    end: body.end,
    warnings: [],
    usage: [],
    ...more,
  } as BookingWrite;
}

/** The plan with a planner signed in; the dry run answers `dry`, a save `save` (saved, by default). */
function world(
  options: PlanningWorld & {
    dry?: Partial<BookingWrite>;
    save?: (request: FakeRequest) => Response;
  } = {},
) {
  return planningWorld({
    held: PLANNER,
    ...options,
    more: {
      'POST /api/v1/bookings': (request) =>
        isDryRun(request)
          ? json(answered(request, options.dry))
          : (options.save?.(request) ?? json(answered(request), 201)),
      ...options.more,
    },
  });
}

/** The Schedule, and the dialog for `person` drawn from `from` to `to` (exclusive), days in Berlin. */
async function allocate(api: ReturnType<typeof planningWorld>, person: string, from: string, to: string) {
  renderApp('/o/a/planning', api);
  await screen.findByTestId('timeline');
  const event = new CustomEvent('os-new-booking', {
    cancelable: true,
    detail: { resources: [person], start: new Date(midnight(from)), end: new Date(midnight(to)) },
  });
  act(() => (seen.props.onNewBooking as (event: Event) => void)(event));
  const element = await screen.findByRole('dialog');
  return { element, dialog: within(element) };
}

const inputValue = (element: HTMLElement) => (element as HTMLInputElement).value;

describe('the projects', () => {
  it('are those that take allocations, by client: none archived or done', async () => {
    const old = projectOut(APOLLO, 'c-acme', null, { booking_type_id: 'bt-old', name: 'Old', archived: true });
    const done = projectOut(COSMOS, null, null, { booking_type_id: 'bt-done', name: 'Shipped', status: 'done' });
    const { dialog } = await allocate(
      world({ plan: { projects: [old, ...PLAN_STATE.projects, done] } }),
      'p-alice',
      '2027-03-15',
      '2027-03-18',
    );
    const project = dialog.getByLabelText('Project') as HTMLSelectElement;
    expect([...project.options].map((option) => option.textContent)).toEqual(['Apollo', 'Borealis', 'Cosmos']);
    expect([...project.querySelectorAll('optgroup')].map((group) => group.label)).toEqual([
      'Acme',
      'Globex',
      'No client',
    ]);
    expect(project.value).toBe(APOLLO.id);
  });

  it('is made over the allocation when none takes allocations, which goes on with it', async () => {
    const old = projectOut(APOLLO, 'c-acme', null, { archived: true });
    const website = projectOut(COSMOS, null, null, { booking_type_id: 'bt-web', name: 'Website' });
    let made = false;
    const api = world({
      plan: { projects: [old] },
      more: {
        'POST /api/v1/plugins/products/planning/projects': () => {
          made = true;
          return json(website, 201);
        },
        'GET /api/v1/plugins/products/planning': () => json({ ...PLAN_STATE, projects: made ? [old, website] : [old] }),
      },
    });
    const { dialog } = await allocate(api, 'p-alice', '2027-03-15', '2027-03-18');
    expect(dialog.getByText('No project takes allocations. Add one first.')).toBeTruthy();
    expect(dialog.queryByRole('button', { name: 'Allocate' })).toBeNull();
    const add = dialog.getByRole('button', { name: 'New project' });
    expect(add.className).toContain('MuiButton-colorPrimary'); // the way on, not a grey button beside "Cancel"
    fireEvent.click(add);
    const project = within(await screen.findByRole('dialog', { name: 'New project' }));
    fireEvent.click(project.getByRole('button', { name: 'Cancel' })); // back to the allocation, nothing made
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New project' })).toBeNull());
    fireEvent.click(dialog.getByRole('button', { name: 'New project' }));
    const again = within(await screen.findByRole('dialog', { name: 'New project' }));
    fireEvent.change(again.getByLabelText('Name'), { target: { value: 'Website' } });
    fireEvent.click(again.getByRole('button', { name: 'Add the project' }));
    const back = within(await screen.findByRole('dialog', { name: 'New allocation' }));
    const chosen = (await back.findByLabelText('Project')) as HTMLSelectElement;
    expect(chosen.selectedOptions[0]?.textContent).toBe('Website');
    await waitFor(() => expect(document.activeElement).toBe(chosen)); // the button that had the focus is gone
    expect(screen.queryByRole('dialog', { name: 'New project' })).toBeNull();
    expect(back.getByText(/^For Alice/)).toBeTruthy(); // whom and when it was drawn for
    fireEvent.click(back.getByRole('button', { name: 'Allocate' }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(sent(api)[0]?.body).toMatchObject({ booking_type_id: 'bt-web', start: midnight('2027-03-15') });
  });
});

describe('how much', () => {
  it('starts at the project’s own default, at most the person’s day, and takes percent of their day', async () => {
    // The plan's default is new projects'; Apollo keeps its own.
    const [apollo, ...others] = PLAN_STATE.projects as [ProjectOut, ...ProjectOut[]];
    const api = world({ plan: { default_allocation: 2, projects: [{ ...apollo, default_amount: 6 }, ...others] } });
    const { dialog } = await allocate(api, 'p-ben', '2027-03-15', '2027-03-18');
    expect(dialog.getByText(/^For Ben, who has 4 h a day/)).toBeTruthy();
    const hours = dialog.getByLabelText('Hours a day');
    expect(inputValue(hours)).toBe('4');
    expect(dialog.getByText('= 100% of 4 h a day')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'In percent' }));
    const percent = dialog.getByLabelText('Percent of the day');
    expect(inputValue(percent)).toBe('100');
    expect(dialog.getByText('= 4 h a day')).toBeTruthy();
    fireEvent.change(percent, { target: { value: '50' } });
    expect(dialog.getByText('= 2 h a day')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'In hours' }));
    expect(inputValue(dialog.getByLabelText('Hours a day'))).toBe('2');
    fireEvent.click(dialog.getByRole('button', { name: 'In percent' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Allocate' }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(sent(api)[0]?.body).toMatchObject({ resources: [{ resource_id: 'p-ben', amount: 2 }] });
  });

  it('follows the chosen project’s default, a whole day without one, until an amount is typed', async () => {
    const own = { [APOLLO.id]: 6, [BOREALIS.id]: null, [COSMOS.id]: 3 };
    const projects = PLAN_STATE.projects.map((item) => ({
      ...item,
      default_amount: own[item.booking_type_id] ?? null,
    }));
    const { dialog } = await allocate(
      world({ plan: { default_allocation: 4, projects } }),
      'p-alice',
      '2027-03-15',
      '2027-03-18',
    );
    const project = dialog.getByLabelText('Project');
    expect(inputValue(dialog.getByLabelText('Hours a day'))).toBe('6');
    fireEvent.change(project, { target: { value: BOREALIS.id } });
    expect(inputValue(dialog.getByLabelText('Hours a day'))).toBe('8');
    fireEvent.change(project, { target: { value: COSMOS.id } });
    expect(inputValue(dialog.getByLabelText('Hours a day'))).toBe('3');
    fireEvent.click(dialog.getByRole('button', { name: 'In percent' }));
    expect(inputValue(dialog.getByLabelText('Percent of the day'))).toBe('37.5');
    fireEvent.change(project, { target: { value: APOLLO.id } });
    expect(inputValue(dialog.getByLabelText('Percent of the day'))).toBe('75');
    // Typed, it stays.
    fireEvent.change(dialog.getByLabelText('Percent of the day'), { target: { value: '50' } });
    fireEvent.change(project, { target: { value: BOREALIS.id } });
    expect(inputValue(dialog.getByLabelText('Percent of the day'))).toBe('50');
    fireEvent.click(dialog.getByRole('button', { name: 'In hours' }));
    fireEvent.change(project, { target: { value: COSMOS.id } });
    expect(inputValue(dialog.getByLabelText('Hours a day'))).toBe('4');
  });

  it('asks for an amount above nothing, and checks nothing without one', async () => {
    const api = world();
    const { dialog } = await allocate(api, 'p-alice', '2027-03-15', '2027-03-18');
    expect(dialog.getByText('= 50% of 8 h a day')).toBeTruthy();
    await waitFor(() => expect(dryRuns(api)).toHaveLength(1));
    fireEvent.change(dialog.getByLabelText('Hours a day'), { target: { value: '0' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Allocate' }));
    expect(await dialog.findByText('Enter how much, more than 0.')).toBeTruthy();
    await act(() => new Promise((resolve) => setTimeout(resolve, 500)));
    expect(dryRuns(api)).toHaveLength(1);
    expect(sent(api)).toHaveLength(0);
  });
});

describe('what the dry run says', () => {
  const warning = (code: string, params: Record<string, unknown>) => ({ code, params, overridden: false });

  it('the hours the budget counts, over 100% and away, as sentences in the plan’s zone and words', async () => {
    const api = world({
      dry: {
        usage: [
          {
            quota_id: 'q-apollo',
            subject: 'w-planning',
            period_start: null,
            period_end: null,
            amount: 18,
            remaining: 182,
          },
        ],
        warnings: [
          warning('booking.over_capacity', {
            resource_id: 'p-alice',
            resource_name: 'Alice',
            start: '2027-03-15T23:00:00Z',
            end: '2027-03-16T23:00:00Z',
            load: 10,
            capacity: 8,
          }),
          warning('booking.conflict', {
            resource_id: 'p-alice',
            resource_name: 'Alice',
            start: '2027-03-16T23:00:00Z',
            end: '2027-03-17T23:00:00Z',
          }),
        ],
      },
    });
    const { element, dialog } = await allocate(api, 'p-alice', '2027-03-15', '2027-03-18');
    expect(await dialog.findByText('= 18 h against the budget, 182 h left.')).toBeTruthy();
    expect(dialog.getByText('The budget counts working days; leave isn’t subtracted.')).toBeTruthy();
    expect(dialog.getByText(/^Over 100% \(Mar 16/)).toBeTruthy();
    expect(dialog.getByText(/^Alice is away \(Mar 17, 2027\)/)).toBeTruthy();
    expectPlanningWords(element, 'en');
  });

  describe('over 100% because the person is away', () => {
    /** Alice's vacation (8 h) with the 4 h of the form: the engine counts both. It says her id, not her name. */
    const over = (start: string, end: string) =>
      warning('booking.over_capacity', {
        resource_id: 'p-alice',
        start: midnight(start),
        end: midnight(end),
        load: 12,
        capacity: 8,
      });
    const away = (days: readonly string[], end: string, language?: 'de') =>
      world({
        language,
        dry: { usage: [], warnings: [over('2027-03-16', end)] },
        more: { 'GET /api/v1/workspaces/{workspace_id}/utilization': awayOn('p-alice', days) },
      });

    it('says that they’re away and when, not that so much is planned', async () => {
      const api = away(['2027-03-16', '2027-03-17'], '2027-03-18');
      const { element, dialog } = await allocate(api, 'p-alice', '2027-03-15', '2027-03-20');
      expect(await dialog.findByText('Alice is away on planned days: Mar 16 – 17, 2027.')).toBeTruthy();
      expect(dialog.queryByText(/^Over 100%/)).toBeNull();
      expectPlanningWords(element, 'en');
    });

    it('says it once for a person, whatever the warnings are', async () => {
      const api = world({
        dry: {
          usage: [],
          warnings: [over('2027-03-16', '2027-03-17'), over('2027-03-18', '2027-03-23')],
        },
        more: {
          'GET /api/v1/workspaces/{workspace_id}/utilization': awayOn('p-alice', ['2027-03-16', '2027-03-22']),
        },
      });
      const { dialog } = await allocate(api, 'p-alice', '2027-03-15', '2027-03-26');
      expect(await dialog.findByText('Alice is away on planned days: Mar 16, 2027 and Mar 22, 2027.')).toBeTruthy();
      expect(dialog.getAllByText(/^Over 100%/).map((line) => line.textContent)).toEqual([
        expect.stringMatching(/^Over 100% \(Mar 18\s–\s22, 2027\)/),
      ]);
    });

    it('names a leave over a weekend once, and another day by itself', async () => {
      const api = away(['2027-03-18', '2027-03-19', '2027-03-22', '2027-03-24'], '2027-03-25');
      const { dialog } = await allocate(api, 'p-alice', '2027-03-15', '2027-03-26');
      expect(
        await dialog.findByText('Alice is away on planned days: Mar 18 – 22, 2027 and Mar 24, 2027.'),
      ).toBeTruthy();
      // On the other days it is over 100% without leave.
      expect(
        dialog.getByText(/^Over 100% \(Mar 16\s–\s24, 2027\): 12 h a day planned or away, 8 available\.$/),
      ).toBeTruthy();
    });

    it('in German', async () => {
      const api = away(['2027-03-16'], '2027-03-17', 'de');
      const { element, dialog } = await allocate(api, 'p-alice', '2027-03-15', '2027-03-20');
      expect(await dialog.findByText('Alice ist an eingeplanten Tagen abwesend: 16.03.2027.')).toBeTruthy();
      expectPlanningWords(element, 'de');
    });

    it('says only that it’s over while the days can’t be read', async () => {
      const api = world({
        dry: { usage: [], warnings: [over('2027-03-16', '2027-03-17')] },
        more: { 'GET /api/v1/workspaces/{workspace_id}/utilization': () => refused(500, 'internal') },
      });
      const { dialog } = await allocate(api, 'p-alice', '2027-03-15', '2027-03-20');
      expect(await dialog.findByText(/^Over 100% \(Mar 16, 2027\)/)).toBeTruthy();
      expect(dialog.queryByRole('alert')).toBeNull();
    });
  });

  it('“Checking…” only until the first answer, also when that has nothing to say', async () => {
    const api = world({ dry: { usage: [], warnings: [] } });
    const { dialog } = await allocate(api, 'p-alice', '2027-03-15', '2027-03-18');
    await waitFor(() => expect(dryRuns(api)).toHaveLength(1));
    await waitFor(() => expect(dialog.queryByText('Checking…')).toBeNull());
    const said: string[] = [];
    const box = dialog.getByRole('status');
    const watch = new MutationObserver(() => said.push(box.textContent ?? ''));
    watch.observe(box, { childList: true, subtree: true, characterData: true });
    fireEvent.change(dialog.getByLabelText('Hours a day'), { target: { value: '3' } });
    await waitFor(() => expect(dryRuns(api)).toHaveLength(2));
    await waitFor(() => expect(box.getAttribute('aria-busy')).toBeNull());
    watch.disconnect();
    expect(said.join('')).toBe('');
  });

  it('over the budget, once', async () => {
    const api = world({
      dry: {
        usage: [
          {
            quota_id: 'q-apollo',
            subject: 'w-planning',
            period_start: null,
            period_end: null,
            amount: 18,
            remaining: -10,
          },
        ],
        warnings: [
          warning('quota.exceeded', {
            quota_id: 'q-apollo',
            name: 'Apollo',
            subject: 'w-planning',
            unit: 'working_hours',
            period_start: null,
            period_end: null,
            available: 200,
            used: 210,
          }),
        ],
      },
    });
    const { dialog } = await allocate(api, 'p-alice', '2027-03-15', '2027-03-18');
    expect(await dialog.findByText('= 18 h against the budget, 10 h over it.')).toBeTruthy();
    expect(dialog.queryByText(/exceeds/)).toBeNull();
  });
});

describe('saving', () => {
  it('allocates the person drawn, with their account, on the days and project chosen', async () => {
    const api = world();
    const { dialog } = await allocate(api, 'p-alice', '2027-03-15', '2027-03-18');
    fireEvent.change(dialog.getByLabelText('Project'), { target: { value: COSMOS.id } });
    fireEvent.change(dialog.getByLabelText('Last day'), { target: { value: '2027-03-19' } });
    fireEvent.change(dialog.getByLabelText('Note'), { target: { value: ' Kick-off ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Allocate' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const body = sent(api)[0]?.body as BookingIn;
    expect(body).toEqual({
      booking_type_id: COSMOS.id,
      start: midnight('2027-03-15'),
      end: midnight('2027-03-20'),
      resources: [{ resource_id: 'p-alice', amount: 4 }],
      booked_for: 'u-alice',
      description: 'Kick-off',
    });
  });

  it('with a mouse: a project from the list, days typed part by part, percent by its button', async () => {
    mouse();
    const api = world();
    const { dialog } = await allocate(api, 'p-alice', '2027-03-15', '2027-03-18');
    const project = dialog.getByLabelText('Project');
    expect(chosen(project)).toBe('Apollo');
    await choose(project, 'Cosmos');
    expect(chosen(project)).toBe('Cosmos');
    // The last day follows a later first one.
    await setDay(dialog.getByLabelText('First day'), '2027-03-22');
    expect(dayOf(dialog.getByLabelText('Last day'))).toBe('2027-03-22');
    await setDay(dialog.getByLabelText('Last day'), '2027-03-24');
    const [hours, percent] = ['In hours', 'In percent'].map((name) => dialog.getByRole('button', { name }));
    expect([hours, percent].map((button) => button?.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    fireEvent.click(percent as HTMLElement);
    expect([hours, percent].map((button) => button?.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    // Pressed again, it stays the unit.
    fireEvent.click(percent as HTMLElement);
    expect(percent?.getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(dialog.getByLabelText('Percent of the day'), { target: { value: '25' } });
    fireEvent.click(dialog.getByRole('checkbox', { name: /^Tentative/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'Allocate' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent(api)[0]?.body).toEqual({
      booking_type_id: COSMOS.id,
      start: midnight('2027-03-22'),
      end: midnight('2027-03-25'),
      resources: [{ resource_id: 'p-alice', amount: 2 }],
      booked_for: 'u-alice',
      tentative: true,
    });
  });

  it('allocates an open role, and a person without an account, for nobody’s account', async () => {
    const api = world();
    const { dialog } = await allocate(api, OPEN_ROLE.id, '2027-03-15', '2027-03-18');
    fireEvent.click(dialog.getByRole('button', { name: 'Allocate' }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(sent(api)[0]?.body).toMatchObject({
      resources: [{ resource_id: OPEN_ROLE.id, amount: 4 }],
      booked_for: null,
    });
  });

  it('starts tentative on a tentative project, and sends it', async () => {
    const api = world();
    const { dialog } = await allocate(api, 'p-alice', '2027-03-15', '2027-03-18');
    const tentative = dialog.getByLabelText(/^Tentative/) as HTMLInputElement;
    expect(tentative.checked).toBe(false);
    fireEvent.change(dialog.getByLabelText('Project'), { target: { value: BOREALIS.id } });
    expect(tentative.checked).toBe(true);
    fireEvent.click(dialog.getByRole('button', { name: 'Allocate' }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(sent(api)[0]?.body).toMatchObject({ booking_type_id: BOREALIS.id, tentative: true });
  });

  it('says a refusal as a sentence, and stays open', async () => {
    const api = world({ save: () => refused(403, 'booking.refused', { params: { resource_name: 'Cleo' } }) });
    const { dialog } = await allocate(api, 'p-cleo', '2027-03-15', '2027-03-18');
    fireEvent.click(dialog.getByRole('button', { name: 'Allocate' }));
    expect((await dialog.findByRole('alert')).textContent).toBe('You can’t plan Cleo.');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('says an amount over the person’s day at the amount', async () => {
    const api = world({
      save: () =>
        refused(422, 'validation_failed', {
          errors: [
            {
              code: 'booking.amount_exceeds_capacity',
              path: ['body', 'resources', 0, 'amount'],
              params: { amount: 10, capacity: 8 },
            },
          ],
        }),
    });
    const { dialog } = await allocate(api, 'p-alice', '2027-03-15', '2027-03-18');
    fireEvent.change(dialog.getByLabelText('Hours a day'), { target: { value: '10' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Allocate' }));
    const group = (await dialog.findByText('10 h a day is more than the 8 available.')).closest('fieldset');
    expect(group?.getAttribute('aria-invalid')).toBe('true');
  });
});

describe('what was entered', () => {
  const drawn = () => allocate(world(), 'p-alice', '2027-03-15', '2027-03-18');

  it.each(ALL_WAYS)('is nothing yet for the row and the days drawn: %s closes it', async (way) => {
    const { element, dialog } = await drawn();
    await waitFor(() => expect(dialog.queryByText('Checking…')).toBeNull());
    await expectCloses(element, way);
  });

  it.each([
    ['a day', 'Last day', '2027-03-19'],
    ['the project', 'Project', BOREALIS.id],
    ['the hours', 'Hours a day', '3'],
    ['the note', 'Note', 'Kick-off'],
  ])('isn’t dropped without a question: %s', async (_, label, value) => {
    const { element, dialog } = await drawn();
    fireEvent.change(dialog.getByLabelText(label), { target: { value } });
    await expectAsks(element);
    expect(inputValue(dialog.getByLabelText(label))).toBe(value);
  });

  it('stays after a refusal, and is still asked about', async () => {
    const { element, dialog } = await allocate(
      world({ save: () => refused(409, 'booking.overlap') }),
      'p-alice',
      '2027-03-15',
      '2027-03-18',
    );
    fireEvent.change(dialog.getByLabelText('Note'), { target: { value: 'Kick-off' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Allocate' }));
    expect(await dialog.findByRole('alert')).toBeTruthy();
    expect(inputValue(dialog.getByLabelText('Note'))).toBe('Kick-off');
    await expectAsks(element);
  });

  it('scrolls under the title while the buttons stay', async () => {
    const { element } = await drawn();
    expectInFoot(element, 'Allocate', 'Cancel');
  });
});

describe('without a person drawn', () => {
  async function fresh(api: ReturnType<typeof planningWorld>) {
    renderApp('/o/a/planning', api);
    await screen.findByTestId('timeline');
    fireEvent.click(screen.getByRole('button', { name: 'New allocation' }));
    return within(await screen.findByRole('dialog', { name: 'New allocation' }));
  }

  it('offers the people by team, then the open roles: nobody who has left', async () => {
    const people = RESOURCES.map((one) => (one.id === 'p-ben' ? { ...one, active_until: '2020-01-31' } : one));
    const closed = { id: 'r-old', name: 'Old role', capacity: 8, active_until: '2020-01-31', node_id: null };
    const dialog = await fresh(
      world({
        plan: { roles: [...PLAN_STATE.roles, closed] },
        more: {
          'GET /api/v1/resources': (request) => {
            const type = request.query.get('resource_type_id');
            return page(people.filter((one) => (type ? one.resource_type_id === type : one.user_id === 'u-alice')));
          },
        },
      }),
    );
    const person = dialog.getByLabelText('Person') as HTMLSelectElement;
    expect(chosen(person)).toBe('Choose a person');
    expect([...person.options].map((option) => option.textContent)).toEqual([
      'Choose a person',
      'Alice',
      'Cleo',
      'Dan',
      'Senior designer',
    ]);
    expect([...person.querySelectorAll('optgroup')].map((group) => group.label)).toEqual([
      'Engineering',
      'Sales',
      'Design',
      'Open roles',
    ]);
  });

  it('asks for the person and the days at their fields', async () => {
    const api = world();
    const dialog = await fresh(api);
    fireEvent.click(dialog.getByRole('button', { name: 'Allocate' }));
    expect(await dialog.findByText('Choose who it’s for.')).toBeTruthy();
    expect(dialog.getByText('Choose the first and the last day.')).toBeTruthy();
    expect(dialog.getByLabelText('Person').getAttribute('aria-invalid')).toBe('true');
    expect(sent(api)).toHaveLength(0);
    expect(dryRuns(api)).toHaveLength(0);
  });

  it('keeps the hours within the chosen person’s day, and sends it for their account', async () => {
    const [apollo, ...others] = PLAN_STATE.projects as [ProjectOut, ...ProjectOut[]];
    const api = world({ plan: { projects: [{ ...apollo, default_amount: 6 }, ...others] } });
    const dialog = await fresh(api);
    expect(inputValue(dialog.getByLabelText('Hours a day'))).toBe('6');
    fireEvent.change(dialog.getByLabelText('Person'), { target: { value: 'p-ben' } });
    expect(dialog.getByText('4 h a day')).toBeTruthy();
    expect(inputValue(dialog.getByLabelText('Hours a day'))).toBe('4');
    fireEvent.change(dialog.getByLabelText('First day'), { target: { value: '2027-03-15' } });
    // The last day follows the first.
    expect(inputValue(dialog.getByLabelText('Last day'))).toBe('2027-03-15');
    fireEvent.click(dialog.getByRole('button', { name: 'Allocate' }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(sent(api)[0]?.body).toEqual({
      booking_type_id: APOLLO.id,
      start: midnight('2027-03-15'),
      end: midnight('2027-03-16'),
      resources: [{ resource_id: 'p-ben', amount: 4 }],
      booked_for: 'u-ben',
    });
  });
});

describe('Planning’s words', () => {
  it('in German', async () => {
    const { element, dialog } = await allocate(world({ language: 'de' }), 'p-alice', '2027-03-15', '2027-03-18');
    expect(dialog.getByRole('heading', { name: 'Neue Zuteilung' })).toBeTruthy();
    expect(dialog.getByLabelText('Projekt')).toBeTruthy();
    expect(inputValue(dialog.getByLabelText('Erster Tag'))).toBe('2027-03-15');
    expect(dialog.getByRole('button', { name: 'Zuteilen' })).toBeTruthy();
    expectPlanningWords(element, 'de');
  });
});
