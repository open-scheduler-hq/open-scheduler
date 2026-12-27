/**
 * Swap in a person (M10 spec §7.1): a planner picks a person of the plan and, if they like, a period (from today in
 * the plan's zone, to an open end); the server's dry run says, in sentences, what would move, what is cut at the
 * period's edges, what stays with the open role and why, and what the checks warn of; Swap sends it for real, and a
 * refusal shows as a sentence.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { components } from '../src/api/products-schema';
import { usePlugins } from '../src/plugins/load';
import { usePlanning } from '../src/products/planning/data';
import { OpenRoles } from '../src/products/planning/open-roles';
import { PlanningWords } from '../src/products/planning/words';
import { page as onePage, resourceOut, sent } from './admin';
import { chosen, dayOf, mouse, setDay } from './controls';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import {
  expectPlanningWords,
  MEMBER,
  OPEN_ROLE,
  PERSON_RESOURCES,
  PERSON_TYPE,
  PLANNER,
  PLANNING_WORKSPACE,
  type PlanningOut,
  planningWorld,
} from './planning';
import { renderTree } from './render';
import { ALL_WAYS, expectAsks, expectCloses, expectInFoot } from './ways-out';

type SwapOut = components['schemas']['SwapOut'];

const SWAP = '/api/v1/plugins/products/planning/roles/{role_id}/swap';
const SWAP_PATH = `/api/v1/plugins/products/planning/roles/${OPEN_ROLE.id}/swap`;
const START = '2027-03-15T08:00:00Z';
const END = '2027-03-15T16:00:00Z';

/**
 * Everything a swap can answer: one moved, one cut, five left (two series running on, one started, one of an archived
 * project, one taken).
 */
const ANSWER: SwapOut = {
  moved: ['a-role-apollo'],
  split: [{ booking_id: 'a-role-long', new_ids: ['a-new-1', 'a-new-2'] }],
  left: [
    { booking_id: 'a-series-1', reason: 'series_outside' },
    { booking_id: 'a-series-2', reason: 'series_outside' },
    { booking_id: 'a-started', reason: 'started' },
    { booking_id: 'a-archived', reason: 'archived' },
    { booking_id: 'a-taken', reason: 'already_on' },
  ],
  warnings: [
    { code: 'booking.over_capacity', params: { start: START, end: END, load: 12, capacity: 8 }, overridden: false },
    { code: 'booking.conflict', params: { resource_name: 'Ben', start: START, end: END }, overridden: false },
  ],
};

const NOTHING: SwapOut = { moved: [], split: [], left: [], warnings: [] };

/** Eve left in January, Fay leaves in June: on 11 March 2027 only Fay is still a person to swap in. */
const EVE = resourceOut({
  id: 'p-eve',
  name: 'Eve',
  resource_type_id: PERSON_TYPE.id,
  capacity: 8,
  fields: { team: 'sales' },
  active_until: '2027-01-31',
});
const FAY = resourceOut({
  id: 'p-fay',
  name: 'Fay',
  resource_type_id: PERSON_TYPE.id,
  capacity: 8,
  fields: {},
  active_until: '2027-06-30',
});

function Roles() {
  const plan = usePlanning('a', PLANNING_WORKSPACE);
  const [swapping, setSwapping] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // The plugins' texts: the server's refusals say their sentences.
  const plugins = usePlugins('a');
  if (!plan.data || !plugins.ready) return <p>reading</p>;
  return (
    <PlanningWords>
      <OpenRoles
        data={plan.data}
        reload={plan.reload}
        adding={adding}
        onAdding={setAdding}
        swapping={swapping}
        onSwapping={setSwapping}
      />
    </PlanningWords>
  );
}

function swapWorld(
  options: {
    held?: string[];
    can?: Partial<PlanningOut['can']>;
    language?: 'en' | 'de';
    /** The swap's answer: a dry run's, and the swap's when `swap` isn't given. */
    answer?: Handler;
    swap?: Handler;
  } = {},
) {
  const answer = options.answer ?? (() => json(ANSWER));
  return planningWorld({
    held: options.held ?? PLANNER,
    language: options.language,
    can: options.can,
    more: {
      'GET /api/v1/resources': () => onePage([...PERSON_RESOURCES, EVE, FAY]),
      [`POST ${SWAP}`]: (request: FakeRequest) => {
        const body = request.body as { dry_run?: boolean };
        return body.dry_run || !options.swap ? answer(request) : options.swap(request);
      },
    },
  });
}

/** Opens the swap of the open role. */
async function openSwap(names = { swap: 'Swap in a person', title: 'Swap a person into Senior designer' }) {
  const button = await screen.findByRole('button', { name: names.swap });
  fireEvent.click(button);
  return within(await screen.findByRole('dialog', { name: names.title }));
}

type Dialog = Awaited<ReturnType<typeof openSwap>>;

/** Chooses `name` as the person, once the dialog's own read of People offers them. */
async function choosePerson(dialog: Dialog, name: string) {
  const select = await dialog.findByLabelText('Person');
  const option = (await within(select).findByRole('option', { name })) as HTMLOptionElement;
  fireEvent.change(select, { target: { value: option.value } });
}

const dryRuns = (requests: readonly FakeRequest[]) =>
  sent(requests, 'POST', SWAP_PATH).filter((request) => (request.body as { dry_run?: boolean }).dry_run === true);
const swaps = (requests: readonly FakeRequest[]) =>
  sent(requests, 'POST', SWAP_PATH).filter((request) => !(request.body as { dry_run?: boolean }).dry_run);

const ZONE = process.env.TZ;

/** Seen from Los Angeles: the dialog's days and the dry run's times are the plan's, in Berlin. */
beforeEach(() => {
  process.env.TZ = 'America/Los_Angeles';
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  // Half past midnight on 11 March in Berlin, the plan's zone, while it's still 10 March in UTC and Los Angeles.
  vi.setSystemTime(new Date('2027-03-10T23:30:00Z'));
});
afterEach(() => {
  process.env.TZ = ZONE;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the swap dialog', () => {
  it('offers the plan’s current people by team, and starts the period today in the plan’s zone', async () => {
    renderTree('/o/a/planning', swapWorld(), <Roles />);
    const dialog = await openSwap();
    const select = (await dialog.findByLabelText('Person')) as HTMLSelectElement;
    await waitFor(() => expect(select.querySelectorAll('option').length).toBeGreaterThan(1));
    const offered = [...select.querySelectorAll('option')].map((option) => [
      option.closest('optgroup')?.label ?? null,
      option.textContent,
    ]);
    expect(offered).toEqual([
      [null, 'Choose a person'],
      [null, 'Fay'],
      ['Engineering', 'Alice'],
      ['Engineering', 'Ben'],
      ['Sales', 'Cleo'],
      ['Design', 'Dan'],
    ]);
    expect((dialog.getByLabelText('From') as HTMLInputElement).value).toBe('2027-03-11');
    // Left empty, the server starts the period today too.
    expect(dialog.getByText('Empty: from today.')).toBeTruthy();
    expect((dialog.getByLabelText('Last day') as HTMLInputElement).value).toBe('');
    expect(dialog.getByText('Days here are in Europe/Berlin time.')).toBeTruthy();
  });

  it('asks nothing before a person is chosen', async () => {
    const world = swapWorld();
    renderTree('/o/a/planning', world, <Roles />);
    const dialog = await openSwap();
    await within(await dialog.findByLabelText('Person')).findByRole('option', { name: 'Alice' });
    await new Promise((resolve) => window.setTimeout(resolve, 600));
    expect(dryRuns(world.requests)).toEqual([]);
  });

  it('says what the dry run found, in sentences', async () => {
    const world = swapWorld();
    renderTree('/o/a/planning', world, <Roles />);
    const dialog = await openSwap();
    await choosePerson(dialog, 'Alice');
    expect(await dialog.findByText('1 allocation moves to Alice.')).toBeTruthy();
    expect(dryRuns(world.requests).map((request) => request.body)).toEqual([
      { person_id: 'p-alice', from: '2027-03-11', dry_run: true },
    ]);
    const lines = [...dialog.getAllByText(/./, { selector: '.planning-check-line' })].map((line) => line.textContent);
    expect(lines.slice(0, 6)).toEqual([
      '1 allocation moves to Alice.',
      '1 allocation crosses the period’s edges: Alice takes the days inside, the open role keeps the rest.',
      '2 repeating allocations stay with the open role: they go on outside the period.',
      '1 allocation of a repeating series has started and stays with the open role.',
      '1 allocation is on an archived project and stays with the open role.',
      'Alice is on 1 allocation already, so it stays with the open role.',
    ]);
    expect(lines[6]).toMatch(/^Over 100% from .*: 12 h a day planned or away, 8 available\.$/);
    expect(lines[7]).toMatch(/^Ben is away from /);
    expect(lines).toHaveLength(8);
  });

  it('counts the allocations of archived projects that stay with the open role', async () => {
    const archived: SwapOut = {
      moved: [],
      split: [],
      left: [
        { booking_id: 'a-archived-1', reason: 'archived' },
        { booking_id: 'a-archived-2', reason: 'archived' },
      ],
      warnings: [],
    };
    renderTree('/o/a/planning', swapWorld({ answer: () => json(archived) }), <Roles />);
    const dialog = await openSwap();
    await choosePerson(dialog, 'Alice');
    expect(await dialog.findByText('2 allocations are on archived projects and stay with the open role.')).toBeTruthy();
    expect(dialog.queryByText('The open role has no allocations in this period.')).toBeNull();
  });

  it('shows the checks’ days and times in the plan’s zone, not the browser’s', async () => {
    // Midnight 15 March to midnight 20 March in Berlin: 4 pm on 14 and 19 March in Los Angeles.
    const warned: SwapOut = {
      moved: ['a-role-apollo'],
      split: [],
      left: [],
      warnings: [
        {
          code: 'booking.over_capacity',
          params: { start: '2027-03-14T23:00:00Z', end: '2027-03-19T23:00:00Z', load: 12, capacity: 8 },
          overridden: false,
        },
      ],
    };
    renderTree('/o/a/planning', swapWorld({ answer: () => json(warned) }), <Roles />);
    const dialog = await openSwap();
    await choosePerson(dialog, 'Alice');
    await dialog.findByText('1 allocation moves to Alice.');
    const lines = [...dialog.getAllByText(/./, { selector: '.planning-check-line' })].map((line) => line.textContent);
    expect(lines[1]).toMatch(
      /^Over 100% from Mar 15, 2027,? 12:00\sAM to Mar 20, 2027,? 12:00\sAM: 12 h a day planned or away, 8 available\.$/,
    );
  });

  it('sends the period’s last day as the day after it, and no first day when it is cleared', async () => {
    const world = swapWorld();
    renderTree('/o/a/planning', world, <Roles />);
    const dialog = await openSwap();
    await choosePerson(dialog, 'Ben');
    fireEvent.change(dialog.getByLabelText('Last day'), { target: { value: '2027-03-31' } });
    await waitFor(() =>
      expect(dryRuns(world.requests).at(-1)?.body).toEqual({
        person_id: 'p-ben',
        from: '2027-03-11',
        to: '2027-04-01',
        dry_run: true,
      }),
    );
    fireEvent.change(dialog.getByLabelText('From'), { target: { value: '' } });
    fireEvent.change(dialog.getByLabelText('Last day'), { target: { value: '' } });
    await waitFor(() => expect(dryRuns(world.requests).at(-1)?.body).toEqual({ person_id: 'p-ben', dry_run: true }));
  });

  it('with a mouse: a person from the list, the period typed part by part, and what the swap sends', async () => {
    mouse();
    const world = swapWorld();
    renderTree('/o/a/planning', world, <Roles />);
    const dialog = await openSwap();
    const person = await dialog.findByLabelText('Person');
    expect(chosen(person)).toBe('Choose a person');
    // The people come a moment later, into the open list.
    fireEvent.mouseDown(person);
    fireEvent.click(await screen.findByRole('option', { name: 'Ben' }));
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(chosen(person)).toBe('Ben');
    await setDay(dialog.getByLabelText('From'), '2027-03-15');
    await setDay(dialog.getByLabelText('Last day'), '2027-03-31');
    expect(dayOf(dialog.getByLabelText('Last day'))).toBe('2027-03-31');
    fireEvent.click(dialog.getByRole('button', { name: 'Swap' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(swaps(world.requests).map((request) => request.body)).toEqual([
      { person_id: 'p-ben', from: '2027-03-15', to: '2027-04-01' },
    ]);
  });

  it('says when the open role has nothing in the period', async () => {
    renderTree('/o/a/planning', swapWorld({ answer: () => json(NOTHING) }), <Roles />);
    const dialog = await openSwap();
    await choosePerson(dialog, 'Cleo');
    expect(await dialog.findByText('The open role has no allocations in this period.')).toBeTruthy();
  });

  it('says why the dry run refused, and still lets the planner try', async () => {
    const world = swapWorld({
      answer: () =>
        refused(409, 'booking.over_capacity', { params: { start: START, end: END, load: 16, capacity: 8 } }),
    });
    renderTree('/o/a/planning', world, <Roles />);
    const dialog = await openSwap();
    await choosePerson(dialog, 'Dan');
    expect(await dialog.findByText(/^Over 100% from .*: 16 h a day planned or away, 8 available\.$/)).toBeTruthy();
    expect((dialog.getByRole('button', { name: 'Swap' }) as HTMLButtonElement).disabled).toBe(false);
  });

  describe('while another person’s dry run is out', () => {
    /** Alice's dry run answers with `first`; Ben's is held back until `answer`. */
    function heldForBen(first: Handler) {
      let answer: (response: Response) => void = () => undefined;
      const ben = new Promise<Response>((resolve) => {
        answer = resolve;
      });
      const world = swapWorld({
        answer: (request) => ((request.body as { person_id: string }).person_id === 'p-ben' ? ben : first(request)),
      });
      return { world, answer: (body: SwapOut) => answer(json(body)) };
    }
    const lines = (dialog: Dialog) =>
      dialog.queryAllByText(/./, { selector: '.planning-check-line' }).map((line) => line.textContent);

    it('never shows the last person’s result under the new name', async () => {
      const { world, answer } = heldForBen(() => json({ ...ANSWER, warnings: [] }));
      renderTree('/o/a/planning', world, <Roles />);
      const dialog = await openSwap();
      await choosePerson(dialog, 'Alice');
      await dialog.findByText('1 allocation moves to Alice.');
      await choosePerson(dialog, 'Ben');
      expect(lines(dialog)).toEqual([]);
      expect(dialog.getByText('Checking…')).toBeTruthy();
      await waitFor(() => expect(dryRuns(world.requests)).toHaveLength(2));
      expect(lines(dialog)).toEqual([]);
      answer({ ...NOTHING, moved: ['a-1', 'a-2'] });
      expect(await dialog.findByText('2 allocations move to Ben.')).toBeTruthy();
    });

    it('drops the last person’s refusal too', async () => {
      const { world, answer } = heldForBen(() =>
        refused(409, 'booking.over_capacity', { params: { start: START, end: END, load: 16, capacity: 8 } }),
      );
      renderTree('/o/a/planning', world, <Roles />);
      const dialog = await openSwap();
      await choosePerson(dialog, 'Alice');
      await dialog.findByText(/^Over 100% from /);
      await choosePerson(dialog, 'Ben');
      expect(lines(dialog)).toEqual([]);
      answer(NOTHING);
      expect(await dialog.findByText('The open role has no allocations in this period.')).toBeTruthy();
    });
  });

  it('keeps a person’s result while their new period is checked, marked busy', async () => {
    renderTree('/o/a/planning', swapWorld(), <Roles />);
    const dialog = await openSwap();
    await choosePerson(dialog, 'Alice');
    const line = await dialog.findByText('1 allocation moves to Alice.');
    fireEvent.change(dialog.getByLabelText('Last day'), { target: { value: '2027-03-31' } });
    expect(dialog.getByText('1 allocation moves to Alice.')).toBeTruthy();
    expect(line.closest('[role="status"]')?.getAttribute('aria-busy')).toBe('true');
  });

  it('swaps for real without a dry run, then says what moved and reads the plan again', async () => {
    const world = swapWorld({ swap: () => json({ ...ANSWER, warnings: [] }) });
    renderTree('/o/a/planning', world, <Roles />);
    const dialog = await openSwap();
    await choosePerson(dialog, 'Alice');
    await dialog.findByText('1 allocation moves to Alice.');
    const reads = sent(world.requests, 'GET', '/api/v1/plugins/products/planning').length;
    fireEvent.click(dialog.getByRole('button', { name: 'Swap' }));
    expect(
      await screen.findByText('Alice took over 2 allocations of Senior designer. 5 stay with the open role.'),
    ).toBeTruthy();
    expect(swaps(world.requests).map((request) => request.body)).toEqual([
      { person_id: 'p-alice', from: '2027-03-11' },
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() =>
      expect(sent(world.requests, 'GET', '/api/v1/plugins/products/planning').length).toBeGreaterThan(reads),
    );
  });

  it('says to choose a person when none is chosen, and sends nothing', async () => {
    const world = swapWorld();
    renderTree('/o/a/planning', world, <Roles />);
    const dialog = await openSwap();
    await within(await dialog.findByLabelText('Person')).findByRole('option', { name: 'Alice' });
    fireEvent.click(dialog.getByRole('button', { name: 'Swap' }));
    expect(await dialog.findByText('Choose who takes the allocations.')).toBeTruthy();
    expect(dialog.getByLabelText('Person').getAttribute('aria-invalid')).toBe('true');
    expect(swaps(world.requests)).toEqual([]);
  });

  it('shows a stale swap’s refusal as a sentence and stays open', async () => {
    const world = swapWorld({ swap: () => refused(409, 'products.swap_stale') });
    renderTree('/o/a/planning', world, <Roles />);
    const dialog = await openSwap();
    await choosePerson(dialog, 'Alice');
    await dialog.findByText('1 allocation moves to Alice.');
    fireEvent.click(dialog.getByRole('button', { name: 'Swap' }));
    expect(
      await dialog.findByText(
        'An allocation of this open role changed in the meantime, so nothing was moved. Look again and swap once more.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('shows “not a person” at the person', async () => {
    const world = swapWorld({
      swap: () =>
        refused(422, 'validation_failed', {
          errors: [{ code: 'products.not_a_person', path: ['body', 'person_id'], params: {} }],
        }),
    });
    renderTree('/o/a/planning', world, <Roles />);
    const dialog = await openSwap();
    await choosePerson(dialog, 'Fay');
    fireEvent.click(dialog.getByRole('button', { name: 'Swap' }));
    expect(await dialog.findByText('This isn’t a person in People.')).toBeTruthy();
    expect(dialog.getByLabelText('Person').getAttribute('aria-invalid')).toBe('true');
  });

  it.each(ALL_WAYS)('closes by %s at once while nobody is chosen', async (way) => {
    renderTree('/o/a/planning', swapWorld(), <Roles />);
    const dialog = await openSwap();
    await within(await dialog.findByLabelText('Person')).findByRole('option', { name: 'Ben' });
    await expectCloses(screen.getByRole('dialog'), way);
  });

  it('asks before it drops whom was chosen or a period, with its buttons in view', async () => {
    renderTree('/o/a/planning', swapWorld(), <Roles />);
    const dialog = await openSwap();
    const element = screen.getByRole('dialog');
    expectInFoot(element, 'Swap', 'Cancel');
    await choosePerson(dialog, 'Ben');
    await expectAsks(element);
    expect(chosen(dialog.getByLabelText('Person'))).toBe('Ben');
  });

  it('closes on Cancel without a swap', async () => {
    const world = swapWorld();
    renderTree('/o/a/planning', world, <Roles />);
    const dialog = await openSwap();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(swaps(world.requests)).toEqual([]);
  });

  it('offers no swap to a team member, nor to who only arranges teams', async () => {
    renderTree('/o/a/planning', swapWorld({ held: MEMBER, can: { roles: true } }), <Roles />);
    await screen.findByText('Senior designer');
    expect(screen.queryByRole('button', { name: 'Swap in a person' })).toBeNull();
  });
});

describe('Planning’s words', () => {
  const NAMES = {
    en: { swap: 'Swap in a person', title: 'Swap a person into Senior designer' },
    de: { swap: 'Person einsetzen', title: 'Person für Senior designer einsetzen' },
  } as const;

  it('says it is checking as the other German texts of Planning do', async () => {
    renderTree('/o/a/planning', swapWorld({ language: 'de' }), <Roles />);
    const dialog = await openSwap(NAMES.de);
    await choosePerson(dialog, 'Alice');
    expect(dialog.getByText('Wird geprüft …')).toBeTruthy();
  });

  it.each(['en', 'de'] as const)('says none of the engine’s words (%s)', async (language) => {
    const names = NAMES[language];
    renderTree('/o/a/planning', swapWorld({ language }), <Roles />);
    const dialog = await openSwap(names);
    await choosePerson(dialog, 'Alice');
    await waitFor(() => expect(dialog.getAllByText(/./, { selector: '.planning-check-line' }).length).toBe(8));
    expectPlanningWords(document.body, language);
  });
});
