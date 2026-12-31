/** Leave's request form (M10 spec §5.3): picked days, the check as they change, and whom it books for. */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLeave } from '../src/products/leave/data';
import { RequestDialog, type RequestInitial } from '../src/products/leave/request';
import { LeaveWords } from '../src/products/leave/words';
import { bookingTypeOut } from './admin';
import { choose, chosen, mouse, setDay } from './controls';
import { type FakeRequest, json, refused } from './fake-api';
import {
  EMPLOYEE,
  expectLeaveWords,
  HR,
  isDryRun,
  LEAVE_WORKSPACE,
  type LeaveWorld,
  leave,
  leaveWorld,
  RESOURCES,
  SICK,
  TYPES,
} from './leave';
import { renderTree } from './render';
import { ALL_WAYS, expectAsks, expectCloses, expectInFoot } from './ways-out';

const ZONE = process.env.TZ;

function answer(overrides: Record<string, unknown> = {}) {
  return {
    ...leave('p-alice', '2027-01-10T23:00:00Z', '2027-01-13T23:00:00Z', { status: 'requested' }),
    warnings: [],
    usage: [
      { quota_id: 'q-vacation', subject: 'p-alice', period_start: null, period_end: null, amount: 3, remaining: 24 },
    ],
    working_time: [{ resource_id: 'p-alice', days: 3, hours: 24 }],
    ...overrides,
  };
}

const saved = vi.fn();
const closed = vi.fn();

function Harness(props: { initial?: RequestInitial | undefined }) {
  const state = useLeave(LEAVE_WORKSPACE);
  const [open, setOpen] = useState(true);
  if (!state.data || !open) return null;
  return (
    <LeaveWords>
      <RequestDialog
        organization="a"
        workspace={LEAVE_WORKSPACE}
        data={state.data}
        {...(props.initial ? { initial: props.initial } : {})}
        onClose={() => {
          closed();
          setOpen(false);
        }}
        onSaved={(booking) => {
          saved(booking);
          setOpen(false);
        }}
      />
    </LeaveWords>
  );
}

const WEEK = { first: '2027-01-11', last: '2027-01-13', firstPart: 'day', lastPart: 'day' } as const;

async function open(
  options: LeaveWorld & {
    initial?: RequestInitial;
    answers?: (request: FakeRequest) => Response | Promise<Response>;
  } = {},
) {
  const { initial, answers, ...world } = options;
  const api = leaveWorld({
    ...world,
    more: { 'POST /api/v1/bookings': answers ?? (() => json(answer(), 201)), ...world.more },
  });
  const view = renderTree('/o/a/leave', api, <Harness initial={initial} />);
  const dialog = await screen.findByRole('dialog');
  const posts = () =>
    api.requests.filter((request) => request.method === 'POST' && request.path === '/api/v1/bookings');
  return { ...view, api, dialog, posts, form: within(dialog) };
}

const pick = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Presses the part of the day `name` of the group called `label`. */
const press = (label: string, name: string) =>
  fireEvent.click(within(screen.getByRole('group', { name: label })).getByRole('button', { name }));

beforeEach(() => {
  saved.mockClear();
  closed.mockClear();
});
afterEach(() => {
  process.env.TZ = ZONE;
  vi.useRealTimers();
});

describe('the check', () => {
  it('is asked once after the last change, for the company’s days, and shows days and balance', async () => {
    process.env.TZ = 'America/Los_Angeles';
    const { posts, form } = await open();
    pick('First day', '2027-01-11');
    pick('Last day', '2027-01-12');
    pick('Last day', '2027-01-13');
    expect(await form.findByText('3 working days')).toBeTruthy();
    expect(form.getByText('Vacation days: 3 days used, 24 days left after this')).toBeTruthy();
    expect(posts()).toHaveLength(1);
    expect(isDryRun(posts()[0] as FakeRequest)).toBe(true);
    expect(posts()[0]?.body).toEqual({
      booking_type_id: 't-vacation',
      start: '2027-01-10T23:00:00.000Z',
      end: '2027-01-13T23:00:00.000Z',
      resources: [{ resource_id: 'p-alice' }],
    });
  });

  it('moves the last day along with the first', async () => {
    const { form } = await open({ initial: { days: WEEK } });
    pick('First day', '2027-01-20');
    expect((form.getByLabelText('Last day') as HTMLInputElement).value).toBe('2027-01-20');
  });

  it('keeps the newest answer when an older one comes later, and none for incomplete days', async () => {
    const waiting: ((response: Response) => void)[] = [];
    const { posts, form } = await open({
      initial: { days: WEEK },
      answers: () => new Promise<Response>((resolve) => waiting.push(resolve)),
    });
    await waitFor(() => expect(posts()).toHaveLength(1));
    pick('Last day', '2027-01-14');
    await waitFor(() => expect(posts()).toHaveLength(2));
    await act(async () =>
      waiting[1]?.(json(answer({ working_time: [{ resource_id: 'p-alice', days: 4, hours: 32 }] }), 201)),
    );
    expect(await form.findByText('4 working days')).toBeTruthy();
    await act(async () => waiting[0]?.(json(answer(), 201)));
    expect(form.queryByText('3 working days')).toBeNull();
    pick('First day', '');
    await waitFor(() => expect(form.queryByText(/working days/)).toBeNull());
  });

  describe('of days that are planned already', () => {
    const over = (start: string, end: string, person = 'p-alice') => ({
      code: 'booking.over_capacity',
      params: { resource_id: person, start, end, load: 14, capacity: 8 },
      overridden: false,
    });
    const CHRISTMAS = over('2026-12-27T23:00:00Z', '2026-12-31T23:00:00Z');
    const JANUARY = over('2027-01-10T23:00:00Z', '2027-01-15T23:00:00Z');
    /** Leave they have already, by the read of the days in question. */
    const held = (...items: ReturnType<typeof leave>[]) => ({
      'GET /api/v1/bookings': () => json({ items, next_cursor: null, users: [] }),
    });
    const planned = async (warnings: unknown[], options: Parameters<typeof open>[0] = {}) => {
      process.env.TZ = 'America/Los_Angeles';
      const found = await open({
        initial: { days: WEEK },
        answers: () => json(answer({ warnings }), 201),
        ...options,
        more: { ...held(), ...options.more },
      });
      // The numbers are the engine's: hours of a day, which say nothing here.
      const said = () => within(found.dialog).getByRole('status').textContent ?? '';
      return { ...found, said };
    };

    it('names the days they are planned on projects, in the company’s zone and without the numbers', async () => {
      const { form, said, api } = await planned([CHRISTMAS, JANUARY]);
      const text = 'You’re planned on projects on these days: Dec 28 – 31, 2026 and Jan 11 – 15, 2027.';
      expect(await form.findByText(text)).toBeTruthy();
      expect(said()).not.toMatch(/14|\b8\b|AM|available/);
      const query = api.requests.find(
        (request) => request.path === '/api/v1/bookings' && request.method === 'GET',
      )?.query;
      expect(query?.get('resource_id')).toBe('p-alice');
      expect(query?.get('workspace_id')).toBe(LEAVE_WORKSPACE);
      expect(query?.getAll('status')).toEqual(['requested', 'confirmed']);
      expect([query?.get('from'), query?.get('to')]).toEqual(['2026-12-27T23:00:00.000Z', '2027-01-15T23:00:00.000Z']);
    });

    it('says it of someone else by name, in German too', async () => {
      const days = { ...JANUARY, params: { ...JANUARY.params, resource_id: 'p-cleo' } };
      const { form } = await planned([days], { held: HR, initial: { days: WEEK, personId: 'p-cleo' } });
      expect(await form.findByText('Cleo is planned on projects on these days: Jan 11 – 15, 2027.')).toBeTruthy();
      cleanup();
      const german = await planned([JANUARY], { language: 'de' });
      const text = 'Sie sind an diesen Tagen für Projekte eingeplant: 11.–15.01.2027.';
      expect(await german.form.findByText(text)).toBeTruthy();
      expectLeaveWords(german.dialog);
    });

    it('doesn’t call their own leave a project: ill during a vacation', async () => {
      // Wednesday from midday to Thursday; the other days are a project's.
      const vacation = leave('p-alice', '2027-01-13T11:00:00Z', '2027-01-14T23:00:00Z', { id: 'b-away' });
      const { form } = await planned([JANUARY], { more: held(vacation) });
      expect(await form.findByText('You already have leave on these days: Jan 13 – 14, 2027.')).toBeTruthy();
      const rest = 'You’re planned on projects on these days: Jan 11 – 13, 2027 and Jan 15, 2027.';
      expect(form.getByText(rest)).toBeTruthy();
      cleanup();
      const whole = leave('p-alice', JANUARY.params.start, JANUARY.params.end, { id: 'b-away' });
      const all = await planned([JANUARY], { more: held(whole) });
      expect(await all.form.findByText('You already have leave on these days: Jan 11 – 15, 2027.')).toBeTruthy();
      expect(all.said()).not.toContain('projects');
    });

    it('calls it neither where a colleague’s private leave isn’t shown to the reader', async () => {
      const days = { ...JANUARY, params: { ...JANUARY.params, resource_id: 'p-cleo' } };
      const rights = [...EMPLOYEE, 'booking.book_any'];
      const cleo = { held: rights, initial: { days: WEEK, personId: 'p-cleo' } };
      const { form, said } = await planned([days], cleo);
      expect(await form.findByText('Cleo already has something else on these days: Jan 11 – 15, 2027.')).toBeTruthy();
      expect(said()).not.toMatch(/project|leave|away|sick/i);
      cleanup();
      const german = await planned([days], { ...cleo, language: 'de' });
      const text = 'Cleo hat an diesen Tagen schon etwas anderes: 11.–15.01.2027.';
      expect(await german.form.findByText(text)).toBeTruthy();
      cleanup();
      // Leave that is shown to them is still said, and their own is all theirs to see.
      const shown = leave('p-cleo', '2027-01-10T23:00:00Z', '2027-01-12T23:00:00Z', { id: 'b-cleo' });
      const more = { 'GET /api/v1/bookings': () => json({ items: [shown], next_cursor: null, users: [] }) };
      const part = await planned([days], { ...cleo, more });
      expect(await part.form.findByText('Cleo already has leave on these days: Jan 11 – 12, 2027.')).toBeTruthy();
      expect(part.form.getByText('Cleo already has something else on these days: Jan 13 – 15, 2027.')).toBeTruthy();
      cleanup();
      const own = await planned([JANUARY], { held: rights });
      expect(await own.form.findByText(/^You’re planned on projects/)).toBeTruthy();
    });

    it('says what the rules say when it can’t be read which it is', async () => {
      const { form } = await planned([JANUARY], { more: { 'GET /api/v1/bookings': () => refused(500, 'internal') } });
      expect(await form.findByText(/^Already planned \(Jan 11/)).toBeTruthy();
      expect(form.queryByText(/projects/)).toBeNull();
    });
  });

  it('says a refusal, a warning, no working days and an overdrawn allowance in Leave’s words', async () => {
    const blocked = { name: 'Stocktaking', start: '2027-01-10T23:00:00Z', end: '2027-01-15T23:00:00Z' };
    let reply: () => Response = () => refused(409, 'booking.blocked', { params: blocked });
    const { form, dialog } = await open({ initial: { days: WEEK }, answers: () => reply() });
    expect(await form.findByText(/“Stocktaking”: no leave \(Jan 11/)).toBeTruthy();
    expectLeaveWords(dialog);
    // The server decides: the button still sends.
    expect((form.getByRole('button', { name: 'Request leave' }) as HTMLButtonElement).disabled).toBe(false);
    reply = () =>
      json(
        answer({
          warnings: [{ code: 'booking.concurrent_limit', params: { max: 2, scope: 'Engineering', at: blocked.start } }],
          working_time: [{ resource_id: 'p-alice', days: 0, hours: 0 }],
          usage: [
            {
              quota_id: 'q-vacation',
              subject: 'p-alice',
              period_start: null,
              period_end: null,
              amount: 3,
              remaining: -2,
            },
          ],
        }),
        201,
      );
    pick('Last day', '2027-01-14');
    expect(await form.findByText('No working days')).toBeTruthy();
    expect(form.getByText('Vacation days: 3 days used, 2 more than there are')).toBeTruthy();
    expect(form.getByText(/More than 2 away at once in Engineering/)).toBeTruthy();
  });

  it('says the times of a refusal in Leave’s zone, not the browser’s, as it checks and when it’s sent', async () => {
    process.env.TZ = 'America/Los_Angeles';
    // Monday 11 to Saturday 16 January in Berlin, the company's zone; in Los Angeles from Sunday 10th, 3 PM.
    const params = { name: 'Stocktaking', start: '2027-01-10T23:00:00Z', end: '2027-01-15T23:00:00Z' };
    const { form } = await open({
      initial: { days: WEEK },
      answers: (request) =>
        isDryRun(request)
          ? refused(409, 'booking.blocked', { params })
          : refused(409, 'booking.overlap', { params: { ...params, resource_name: 'Alice' } }),
    });
    expect(await form.findByText(/no leave \(Jan 11\s–\s15, 2027\)\.$/)).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Request leave' }));
    expect((await form.findByRole('alert')).textContent).toMatch(/Alice is already away \(Jan 11\s–\s15, 2027\)\./);
  });

  it('names the leave years when the days fall in two', async () => {
    const part = (start: string, end: string, amount: number) => ({
      quota_id: 'q-vacation',
      subject: 'p-alice',
      period_start: start,
      period_end: end,
      amount,
      remaining: 10,
    });
    const { form } = await open({
      initial: { days: WEEK },
      answers: () =>
        json(answer({ usage: [part('2026-01-01', '2026-12-31', 2), part('2027-01-01', '2027-12-31', 1)] }), 201),
    });
    expect(await form.findByText(/Vacation days \(Jan 1, 2026 – Dec 31, 2026\): 2 days used/)).toBeTruthy();
    expect(form.getByText(/Vacation days \(Jan 1, 2027 – Dec 31, 2027\): 1 day used/)).toBeTruthy();
    cleanup();
    const german = await open({
      language: 'de',
      initial: { days: WEEK },
      answers: () =>
        json(answer({ usage: [part('2026-01-01', '2026-12-31', 2), part('2027-01-01', '2027-12-31', 1)] }), 201),
    });
    expect(
      await german.form.findByText(/^Vacation days \(01\.01\.2026 – 31\.12\.2026\): 2 Tage verbraucht/),
    ).toBeTruthy();
  });
});

describe('sending', () => {
  it('posts what was checked, with the note, and hands the answer on', async () => {
    const { posts, form } = await open({ initial: { days: WEEK, note: 'Skiing' } });
    await form.findByText('3 working days');
    fireEvent.click(form.getByRole('button', { name: 'Request leave' }));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    const [check, sent] = [posts()[0], posts().at(-1)];
    expect(sent?.query.has('dry_run')).toBe(false);
    expect(sent?.body).toEqual(check?.body);
    expect(sent?.body).toMatchObject({ description: 'Skiing' });
  });

  it('keeps the dialog open when it’s refused', async () => {
    const { form } = await open({
      initial: { days: WEEK },
      answers: (request) =>
        isDryRun(request)
          ? json(answer(), 201)
          : refused(409, 'booking.overlap', {
              params: { resource_name: 'Alice', start: '2027-01-10T23:00:00Z', end: '2027-01-13T23:00:00Z' },
            }),
    });
    await form.findByText('3 working days');
    fireEvent.click(form.getByRole('button', { name: 'Request leave' }));
    expect((await form.findByRole('alert')).textContent).toMatch(/Alice is already away \(/);
    expect(saved).not.toHaveBeenCalled();
  });

  it('names half a day in the way as the form does, of the company’s day', async () => {
    process.env.TZ = 'America/Los_Angeles';
    const { form } = await open({
      initial: { days: WEEK },
      answers: () =>
        refused(409, 'booking.overlap', {
          params: { resource_name: 'Alice', start: '2027-01-12T11:00:00Z', end: '2027-01-12T23:00:00Z' },
        }),
    });
    expect(await form.findByText(/Alice is already away \(Jan 12, 2027, the afternoon\)/)).toBeTruthy();
  });

  it('says what is missing instead of sending without days', async () => {
    const { posts, form } = await open();
    fireEvent.click(form.getByRole('button', { name: 'Request leave' }));
    expect(await form.findByText('Choose the days.')).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it.each([
    ['half deleted', '{Backspace}'],
    ['made one that isn’t', '02312027'],
  ])('sends no day that was %s and then cleared, with a mouse', async (_, keys) => {
    mouse();
    const { posts, form } = await open({ initial: { days: WEEK } });
    await form.findByText('3 working days');
    const last = form.getByLabelText('Last day', { selector: '[role="group"]' });
    const user = userEvent.setup();
    await user.click(within(last).getAllByRole('spinbutton')[0] as HTMLElement);
    await user.keyboard(keys);
    const clear = within(last.closest('[data-field]') as HTMLElement).getByRole('button', { name: 'Clear' });
    // Both in one go: nothing between them that would tell the page later.
    fireEvent.click(clear);
    fireEvent.click(form.getByRole('button', { name: 'Request leave' }));
    expect(await form.findByText('Choose the days.')).toBeTruthy();
    expect(posts().filter((request) => !isDryRun(request))).toEqual([]);
    expect(saved).not.toHaveBeenCalled();
  });

  it('sends what was picked and typed with a mouse', async () => {
    mouse();
    const { posts, form } = await open({ held: HR });
    await choose(form.getByLabelText('For'), 'Alice');
    await waitFor(() => expect(chosen(form.getByLabelText('For'))).toBe('Alice'));
    await choose(form.getByLabelText('Leave type'), 'Unpaid leave');
    expect(chosen(form.getByLabelText('Leave type'))).toBe('Unpaid leave');
    const day = (label: string) => form.getByLabelText(label, { selector: '[role="group"]' });
    await setDay(day('First day'), '2027-01-11');
    await setDay(day('Last day'), '2027-01-13');
    press('On the last day', 'To midday');
    // Pressed again, it stays what it is: there is always one.
    press('On the last day', 'To midday');
    const last = within(form.getByRole('group', { name: 'On the last day' }));
    expect(last.getByRole('button', { name: 'To midday' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(form.getByLabelText('Note'), { target: { value: 'Moving house' } });
    expect(await form.findByText('3 working days')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Request leave' }));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(isDryRun(posts().at(-1) as FakeRequest)).toBe(false);
    expect(posts().at(-1)?.body).toEqual({
      booking_type_id: 't-unpaid',
      start: '2027-01-10T23:00:00.000Z',
      end: '2027-01-13T11:00:00.000Z',
      resources: [{ resource_id: 'p-alice' }],
      description: 'Moving house',
    });
  });

  it('is “Save” for leave nobody has to approve', async () => {
    const { form } = await open({
      initial: { typeId: 't-sick', days: WEEK },
      answers: () => json(answer({ status: 'confirmed', usage: [] }), 201),
    });
    expect(await form.findByText('3 working days')).toBeTruthy();
    expect(form.getByRole('button', { name: 'Save' })).toBeTruthy();
  });
});

describe('whom it is for', () => {
  it.each([
    ['en', EMPLOYEE, 'Request leave'],
    ['en', HR, 'Record leave'],
    ['de', EMPLOYEE, 'Urlaub beantragen'],
    ['de', HR, 'Abwesenheit eintragen'],
  ] as const)('is called what the button that opens it says (%s, %#)', async (language, held, title) => {
    const { dialog } = await open({ language, held: [...held] });
    expect(within(dialog).getByRole('heading', { level: 2 }).textContent).toBe(title);
  });

  it.each([
    ['en', EMPLOYEE, 'Request leave'],
    ['en', HR, 'Request leave'],
    ['de', EMPLOYEE, 'Urlaub beantragen'],
    ['de', HR, 'Urlaub beantragen'],
  ] as const)('asks for one’s own that waits for approval, HR’s too (%s, %#)', async (language, held, words) => {
    const { dialog } = await open({ language, held: [...held] });
    expect(within(dialog).getByRole('button', { name: words }).getAttribute('type')).toBe('submit');
  });

  it.each([
    ['en', 'Record leave'],
    ['de', 'Abwesenheit eintragen'],
  ] as const)('records it for somebody else, whoever approves it then (%s)', async (language, words) => {
    const { form } = await open({ language, held: HR, initial: { personId: 'p-cleo' } });
    await form.findByRole('option', { name: 'Cleo' });
    expect(form.getByRole('button', { name: words }).getAttribute('type')).toBe('submit');
  });

  it('records HR’s own that nobody has to approve', async () => {
    const { form } = await open({
      held: HR,
      initial: { days: WEEK },
      answers: () => json(answer({ status: 'confirmed' }), 201),
    });
    expect(await form.findByRole('button', { name: 'Record leave' })).toBeTruthy();
  });

  it('is only the person themself without the right to book for others', async () => {
    const { form } = await open({ held: EMPLOYEE });
    expect(form.queryByLabelText('For')).toBeNull();
  });

  it('is also who leaves later: until their last day they take leave', async () => {
    const day = (from: number) => new Date(Date.now() + from * 86_400_000).toISOString().slice(0, 10);
    const until = new Map([
      ['p-ben', day(60)],
      ['p-cleo', day(-2)],
    ]);
    const people = RESOURCES.map((person) => ({ ...person, active_until: until.get(person.id) ?? null }));
    const { form } = await open({ held: HR, people, initial: { personId: 'p-ben' } });
    await form.findByRole('option', { name: 'Dan' });
    expect((form.getByLabelText('For') as HTMLSelectElement).value).toBe('p-ben');
    expect(form.queryByRole('option', { name: 'Cleo' })).toBeNull();
  });

  it('is anyone who works here for HR; the note of leave without an account isn’t HR’s own', async () => {
    const left = { ...RESOURCES[1], id: 'p-old', name: 'Olga', active_until: '2026-01-31' };
    const { form, posts } = await open({
      held: HR,
      initial: { days: WEEK },
      more: {
        'GET /api/v1/resources': (request) =>
          json({
            items: request.query.has('user_id') ? RESOURCES.slice(0, 1) : [...RESOURCES, left],
            next_cursor: null,
          }),
        'GET /api/v1/workspaces/{workspace_id}/nodes': async () => {
          const { NODES } = await import('./leave');
          return json([...NODES, { ...NODES[2], id: 'n-old', resource_id: 'p-old' }]);
        },
      },
    });
    await form.findByRole('option', { name: 'Cleo' });
    expect(form.queryByRole('option', { name: 'Olga' })).toBeNull();
    expect((form.getByLabelText('For') as HTMLSelectElement).value).toBe('p-alice');
    pick('For', 'p-cleo');
    await waitFor(() =>
      expect(posts().at(-1)?.body).toMatchObject({ resources: [{ resource_id: 'p-cleo' }], booked_for: null }),
    );
    pick('For', 'p-ben');
    await waitFor(() => expect(posts().at(-1)?.body).toMatchObject({ resources: [{ resource_id: 'p-ben' }] }));
    expect(posts().at(-1)?.body).not.toHaveProperty('booked_for');
  });

  it('never shows the last person’s allowance or refusal under the new one', async () => {
    const { form, posts } = await open({
      held: HR,
      initial: { days: WEEK },
      answers: (request) => {
        const [first] = (request.body as { resources: { resource_id: string }[] }).resources;
        if (first?.resource_id === 'p-alice') return json(answer(), 201);
        return first?.resource_id === 'p-ben'
          ? refused(409, 'booking.overlap')
          : new Promise<Response>(() => undefined);
      },
    });
    expect(await form.findByText('3 working days')).toBeTruthy();
    pick('For', 'p-cleo');
    expect(form.queryByText('3 working days')).toBeNull();
    expect(form.getByText('Checking…')).toBeTruthy();
    pick('For', 'p-ben');
    await waitFor(() => expect(posts().at(-1)?.body).toMatchObject({ resources: [{ resource_id: 'p-ben' }] }));
    await waitFor(() => expect(form.queryByText('Checking…')).toBeNull());
    pick('For', 'p-cleo');
    expect(form.getByText('Checking…')).toBeTruthy();
  });

  it('starts empty for HR who isn’t in People', async () => {
    const { form, posts } = await open({ held: HR, own: [], initial: { days: WEEK } });
    await form.findByRole('option', { name: 'Cleo' });
    expect((form.getByLabelText('For') as HTMLSelectElement).value).toBe('');
    // Their days are there: it's the person that is asked for.
    const hint = () => form.getByRole('status').textContent;
    expect(hint()).toBe('Choose the person to see how much leave that is and what’s left.');
    fireEvent.click(form.getByRole('button', { name: 'Record leave' }));
    expect(await form.findByText('Choose a person.')).toBeTruthy();
    fireEvent.change(form.getByLabelText('First day'), { target: { value: '' } });
    expect(hint()).toBe('Choose the person and the days to see how much leave that is and what’s left.');
    fireEvent.change(form.getByLabelText('For'), { target: { value: 'p-cleo' } });
    expect(hint()).toBe('Choose the days to see how much leave that is and what’s left.');
    expect(posts()).toHaveLength(0);
  });

  it('reads the people before it asks HR who isn’t in People, then starts at whom it’s for', async () => {
    let answerPeople: (response: Response) => void = () => undefined;
    const people = new Promise<Response>((resolve) => {
      answerPeople = resolve;
    });
    const { form } = await open({
      held: HR,
      own: [],
      more: {
        'GET /api/v1/resources': (request) =>
          request.query.has('user_id') ? json({ items: [], next_cursor: null }) : people,
      },
    });
    // No form yet: what's typed into it would be gone if there turned out to be nobody.
    expect(form.getByText('Loading…')).toBeTruthy();
    expect(form.queryByLabelText('First day')).toBeNull();
    expect(form.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    await act(async () => answerPeople(json({ items: RESOURCES, next_cursor: null })));
    const whom = (await form.findByLabelText('For')) as HTMLSelectElement;
    expect(whom.selectedOptions[0]?.textContent).toBe('Choose a person');
    expect(document.activeElement).toBe(whom);
  });

  it('says that nobody is in People instead of asking for one of nobody', async () => {
    const left = { ...RESOURCES[0], name: 'Olga', active_until: '2026-01-31' };
    const { form, dialog } = await open({ held: HR, own: [], people: [left as never] });
    expect(await form.findByText(/No one who works here is in People yet/)).toBeTruthy();
    expect(form.queryByLabelText('For')).toBeNull();
    expect(form.queryByLabelText('First day')).toBeNull();
    // Only who runs People gets the way there; the form is gone, so what had the focus is too.
    expect(form.queryByRole('link')).toBeNull();
    const cancel = form.getByRole('button', { name: 'Cancel' });
    expect(document.activeElement).toBe(cancel);
    // A screen reader hears why the form is gone with the button that takes the focus.
    const why = document.getElementById(cancel.getAttribute('aria-describedby') ?? '');
    expect(why?.textContent).toMatch(/No one who works here is in People yet/);
    expectLeaveWords(dialog);
    fireEvent.click(cancel);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('finds a person by typing where many work', async () => {
    mouse();
    const many = Array.from({ length: 30 }, (_, index) => ({
      ...RESOURCES[1],
      id: `p-many-${index}`,
      name: `Person ${index + 1}`,
      user_id: null,
    }));
    const { NODES } = await import('./leave');
    const { form, posts } = await open({
      held: HR,
      initial: { days: WEEK },
      people: [...RESOURCES, ...many] as never,
      more: {
        'GET /api/v1/workspaces/{workspace_id}/nodes': () =>
          json([
            ...NODES,
            ...many.map((person) => ({ ...NODES[2], id: `n-${person.id}`, resource_id: person.id, label: null })),
          ]),
      },
    });
    // The people come after the form: the search that takes the list's place has the focus the list had.
    const whom = () => form.getByRole('combobox', { name: 'For' }) as HTMLInputElement;
    await waitFor(() => expect(whom().value).toBe('Alice'));
    expect(document.activeElement).toBe(whom());
    const user = userEvent.setup();
    await user.clear(whom());
    await user.type(whom(), 'Person 17');
    // With their team under the name.
    await user.click(await screen.findByRole('option', { name: /^Person 17/ }));
    await waitFor(() =>
      expect(posts().at(-1)?.body).toMatchObject({ resources: [{ resource_id: 'p-many-16' }], booked_for: null }),
    );
  });

  it('shows the read of the people that failed, with a way to try again', async () => {
    let fails = true;
    const { form, dialog } = await open({
      held: HR,
      own: [],
      more: {
        'GET /api/v1/resources': (request) => {
          if (request.query.has('user_id')) return json({ items: [], next_cursor: null });
          return fails ? refused(503, 'server.unavailable') : json({ items: RESOURCES, next_cursor: null });
        },
      },
    });
    const again = await form.findByRole('button', { name: 'Try again' });
    expect(form.getByRole('alert').textContent).not.toBe('');
    expectInFoot(dialog, 'Cancel');
    expect(form.queryByText(/No one who works here/)).toBeNull();
    fails = false;
    fireEvent.click(again);
    expect(await form.findByRole('option', { name: 'Cleo' })).toBeTruthy();
    expect(form.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(form.getByLabelText('For')));
  });

  it('still records HR’s own leave when the others can’t be read, and says so at the list', async () => {
    const { form } = await open({
      held: HR,
      more: {
        'GET /api/v1/resources': (request) =>
          request.query.has('user_id')
            ? json({ items: RESOURCES.slice(0, 1), next_cursor: null })
            : refused(503, 'server.unavailable'),
      },
    });
    expect(await form.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect((form.getByLabelText('For') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('Alice');
    expect(form.getByLabelText('First day')).toBeTruthy();
  });
});

describe('halves and types', () => {
  it('offers a half on one day and half a first or last day on more', async () => {
    const { form, posts } = await open({ initial: { days: { ...WEEK, last: '2027-01-11' } } });
    press('How much of the day', 'The afternoon');
    await waitFor(() => expect(posts().at(-1)?.body).toMatchObject({ start: '2027-01-11T11:00:00.000Z' }));
    pick('Last day', '2027-01-13');
    press('On the first day', 'From the morning');
    press('On the last day', 'To midday');
    await waitFor(() =>
      expect(posts().at(-1)?.body).toMatchObject({
        start: '2027-01-10T23:00:00.000Z',
        end: '2027-01-13T11:00:00.000Z',
      }),
    );
    expect(form.queryByLabelText('How much of the day')).toBeNull();
  });

  it('hides the halves on a type of whole days and sends whole days', async () => {
    const whole = bookingTypeOut({ ...SICK, id: 't-whole', name: 'Training', granularity: 'day' });
    const { form, posts } = await open({
      types: [...TYPES, whole],
      initial: { days: { ...WEEK, last: '2027-01-11', firstPart: 'am', lastPart: 'am' } },
    });
    pick('Leave type', 't-whole');
    expect(form.queryByLabelText('How much of the day')).toBeNull();
    await waitFor(() =>
      expect(posts().at(-1)?.body).toMatchObject({
        booking_type_id: 't-whole',
        start: '2027-01-10T23:00:00.000Z',
        end: '2027-01-11T23:00:00.000Z',
      }),
    );
  });

  it('says that colleagues read the note, unless the type is private', async () => {
    const { form } = await open();
    expect(form.getByText('Your colleagues can read this.')).toBeTruthy();
    pick('Leave type', 't-sick');
    expect(form.queryByText('Your colleagues can read this.')).toBeNull();
  });

  it('offers no archived type', async () => {
    const { form } = await open({ types: [TYPES[0] as never, { ...SICK, archived: true }] });
    expect(form.queryByRole('option', { name: 'Sick leave' })).toBeNull();
  });

  it('asks for the fields an administrator added to the type', async () => {
    const asked = { ...TYPES[0], field_defs: [{ key: 'cover', label: 'Covered by', type: 'text', required: true }] };
    const { form, posts } = await open({ types: [asked as never], initial: { days: WEEK } });
    const cover = await form.findByLabelText(/Covered by/);
    fireEvent.input(cover, { target: { value: 'Ben' } });
    fireEvent.click(form.getByRole('button', { name: 'Request leave' }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    expect(posts().at(-1)?.body).toMatchObject({ fields: { cover: 'Ben' } });
  });
});

describe('what was entered', () => {
  const HALF_DAY = { ...WEEK, last: '2027-01-11' };

  it.each(ALL_WAYS)('is nothing yet for the days and the person it was opened with: %s closes it', async (way) => {
    const { form, dialog } = await open({ held: HR, initial: { days: WEEK, personId: 'p-cleo', note: 'Porto' } });
    await form.findByRole('option', { name: 'Ben' });
    expect(await form.findByText('3 working days')).toBeTruthy();
    await expectCloses(dialog, way);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a note', () => pick('Note', 'Porto')],
    ['a day', () => pick('Last day', '2027-01-12')],
    ['a half', () => press('How much of the day', 'The morning')],
    ['a type', () => pick('Leave type', 't-sick')],
  ])('isn’t dropped without a question: %s', async (_, enter) => {
    const { dialog } = await open({ initial: { days: HALF_DAY } });
    enter();
    await expectAsks(dialog);
    expect(closed).not.toHaveBeenCalled();
  });

  it('stays after a refusal, and is still asked about', async () => {
    const { form, dialog } = await open({
      initial: { days: WEEK },
      answers: (request) => (isDryRun(request) ? json(answer(), 201) : refused(409, 'booking.overlap')),
    });
    pick('Note', 'Porto');
    fireEvent.click(form.getByRole('button', { name: 'Request leave' }));
    expect(await form.findByRole('alert')).toBeTruthy();
    expect((form.getByLabelText('Note') as HTMLTextAreaElement).value).toBe('Porto');
    await expectAsks(dialog);
  });

  it('scrolls under the title while the buttons stay', async () => {
    const { dialog } = await open();
    expectInFoot(dialog, 'Request leave', 'Cancel');
  });
});

it('speaks German', async () => {
  const { form, dialog } = await open({ language: 'de', initial: { days: WEEK } });
  expect(await form.findByText('3 Arbeitstage')).toBeTruthy();
  expect(form.getByRole('button', { name: 'Urlaub beantragen' })).toBeTruthy();
  expectLeaveWords(dialog);
});
