/**
 * A plan's store (M12 spec §4.3, §4.7): one change at a time and each saved once, whatever the connection does; answers
 * put in only where they fit; and two people's stores on one server that end up with the same plan.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProblem } from '../src/api/problems';
import type { Change, Operation, PlanApi } from '../src/products/gantt/data';
import { newId } from '../src/products/gantt/data';
import { createPlanStore, inOrder, type NotSaved, type PlanStore, type Result } from '../src/products/gantt/plan-store';
import { problem } from './fake-api';
import { PlanServer, taskId, taskOut } from './gantt';

const [T1, T2, T3] = [taskId(1), taskId(2), taskId(3)] as const;
const named = (store: PlanStore) => store.state.tasks.map((task) => task.name);
const lost = () => new TypeError('Failed to fetch');

/** A `task.change` of what `store` shows, as the page makes one. */
function rename(store: PlanStore, id: string, name: string): Operation {
  return { op: 'task.change', id, version: store.state.byId.get(id)?.version ?? 0, name };
}

/** A promise settled from outside. */
function held<T>() {
  let give: (value: T) => void = () => undefined;
  let fail: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => {
    give = resolve;
    fail = reject;
  });
  return { promise, give, fail };
}

function server(...tasks: number[]) {
  return new PlanServer(
    { revision: 5 },
    (tasks.length > 0 ? tasks : [1, 2, 3]).map((n) => taskOut(n)),
  );
}

/** A store on `plans`, already read; `api`: some of its requests otherwise; `same`: whether its person is signed in. */
async function opened(
  plans: PlanServer,
  user = 'u-alice',
  api: Partial<PlanApi> = {},
  same: () => boolean | null = () => true,
) {
  const real = plans.api(user);
  const spied = {
    read: vi.fn(api.read ?? real.read),
    since: vi.fn(api.since ?? real.since),
    change: vi.fn(api.change ?? real.change),
    undo: vi.fn(api.undo ?? real.undo),
    redo: vi.fn(api.redo ?? real.redo),
  };
  const store = createPlanStore(spied, same);
  store.load();
  await vi.advanceTimersByTimeAsync(0);
  expect(store.state.phase).toBe('ready');
  spied.read.mockClear();
  return { store, api: spied, real };
}

const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(1);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('reading', () => {
  it('has the plan with its tasks, and no change under way', async () => {
    const { store } = await opened(server());
    expect(store.state).toMatchObject({ revision: 5, saving: false, offline: false, canUndo: false, canRedo: false });
    expect(store.state.plan?.name).toBe('New website');
    expect(store.state.plan).not.toHaveProperty('tasks');
    expect(named(store)).toEqual(['Task 1', 'Task 2', 'Task 3']);
  });

  it('says why it could not be read, and reads again when asked', async () => {
    const plans = server();
    const read = vi.fn(plans.api().read).mockRejectedValueOnce(lost());
    const store = createPlanStore({ ...plans.api(), read });
    store.load();
    await settle();
    expect(store.state).toMatchObject({ phase: 'failed', problem: { code: 'network.error' } });
    store.load();
    expect(store.state.phase).toBe('loading');
    await settle();
    expect(store.state.phase).toBe('ready');
  });

  it('says that there is no such plan, apart from one that is gone', async () => {
    const plans = server();
    plans.deleted = true;
    const store = createPlanStore(plans.api());
    store.load();
    await settle();
    expect(store.state).toMatchObject({ phase: 'missing', plan: null });
  });
});

describe('a change', () => {
  it('goes in with its answer, with what it moved, and carries the revision and an id of its own', async () => {
    const plans = server();
    const { store, api } = await opened(plans);
    const before = store.state;
    const sent = store.send([{ op: 'task.add', id: taskId(9), name: 'Paint', after_id: T1 }]);
    expect(store.state.saving).toBe(true);
    await settle();
    expect(await sent).toEqual({ ok: true, notes: [], undone: null });
    expect(store.state).toMatchObject({ revision: 6, saving: false });
    expect(named(store)).toEqual(['Task 1', 'Paint', 'Task 2', 'Task 3']);
    expect(store.state.tasks.map((task) => task.slack)).toEqual([3, 2, 1, 0]);
    expect(before.tasks).toHaveLength(3);
    const body = api.change.mock.calls[0]?.[0];
    expect(body).toMatchObject({ revision: 5, dry_run: false });
    expect(body?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(api.since).not.toHaveBeenCalled();
  });

  it('waits for the one before it, and never runs beside it', async () => {
    const plans = server();
    const answers = [held<void>(), held<void>()];
    let open = 0;
    const { store, api, real } = await opened(plans, 'u-alice', {
      change: async (body, signal) => {
        open += 1;
        expect(open).toBe(1);
        await answers[api.change.mock.calls.length - 1]?.promise;
        open -= 1;
        return real.change(body, signal);
      },
    });
    const results = [store.send([rename(store, T1, 'One')]), store.send([rename(store, T2, 'Two')])];
    await settle();
    expect(api.change).toHaveBeenCalledTimes(1);
    answers[0]?.give();
    await settle();
    expect(api.change).toHaveBeenCalledTimes(2);
    expect(store.state.saving).toBe(true);
    answers[1]?.give();
    await settle();
    expect((await Promise.all(results)).map((result) => result.ok)).toEqual([true, true]);
    const ids = api.change.mock.calls.map(([body]) => body.id);
    expect(new Set(ids).size).toBe(2);
    expect(named(store)).toEqual(['One', 'Two', 'Task 3']);
    expect(store.state.saving).toBe(false);
  });

  it('follows the reader’s own one on the same task, made before its answer was there', async () => {
    const plans = server();
    const { store } = await opened(plans);
    const results = [
      store.send([rename(store, T1, 'First')]),
      store.send([rename(store, T1, 'Second')]),
      store.send([rename(store, T1, 'Third')]),
    ];
    await settle();
    expect((await Promise.all(results)).map((result) => result.ok)).toEqual([true, true, true]);
    expect(plans.tasks.get(T1)?.name).toBe('Third');
    expect(store.state.byId.get(T1)?.version).toBe(4);
  });

  it('may be of a version that only the reader’s own changes have raised since, as from an open dialog', async () => {
    const plans = server();
    const { store } = await opened(plans);
    const dialog = rename(store, T1, 'From the dialog');
    void store.send([rename(store, T1, 'Dragged')]);
    await settle();
    // Its first task raises it as well, though no operation names it.
    void store.send([{ op: 'task.add', id: taskId(9), name: 'Inside', parent_id: T1 }]);
    await settle();
    const sent = store.send([dialog]);
    await settle();
    expect((await sent).ok).toBe(true);
    expect(plans.tasks.get(T1)?.name).toBe('From the dialog');
  });

  it('reads what somebody else changed before it, and puts both in', async () => {
    const plans = server();
    const { store, api } = await opened(plans);
    plans.change('u-ben', newId(), [{ op: 'task.change', id: T2, version: 1, name: 'Ben was here' }]);
    const sent = store.send([rename(store, T1, 'Alice was here')]);
    await settle();
    expect((await sent).ok).toBe(true);
    expect(api.since.mock.calls.map(([since]) => since)).toEqual([5]);
    expect(named(store)).toEqual(['Alice was here', 'Ben was here', 'Task 3']);
    expect(store.state.revision).toBe(7);
  });
});

describe('a connection that drops', () => {
  it('sends the same change again with the same id, and saves it once', async () => {
    const plans = server();
    const real = plans.api();
    let times = 0;
    const { store, api } = await opened(plans, 'u-alice', {
      change: async (body, signal) => {
        const answer = await real.change(body, signal); // it is saved, and nobody hears of it
        times += 1;
        if (times < 3) throw lost();
        return answer;
      },
    });
    const sent = store.send([rename(store, T1, 'Once')]);
    const next = store.send([rename(store, T1, 'Then')]);
    await settle();
    expect(store.state).toMatchObject({ offline: true, saving: true });
    await settle(10_000);
    expect(await sent).toMatchObject({ ok: true });
    expect(await next).toMatchObject({ ok: true });
    const bodies = api.change.mock.calls.map(([body]) => body);
    expect(bodies).toHaveLength(4);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[2]).toEqual(bodies[0]);
    expect(plans.log).toHaveLength(2);
    expect(store.state).toMatchObject({ offline: false, saving: false, revision: 7 });
    expect(named(store)[0]).toBe('Then');
  });

  it('tries at once when the connection is back', async () => {
    const plans = server();
    const change = vi.fn(plans.api().change).mockRejectedValueOnce(lost());
    const { store } = await opened(plans, 'u-alice', { change });
    const sent = store.send([rename(store, T1, 'Back')]);
    await settle(10);
    expect(store.state.offline).toBe(true);
    store.retry();
    await settle();
    expect((await sent).ok).toBe(true);
  });

  it('takes an answer that never comes as lost', async () => {
    const plans = server();
    const change = vi.fn(plans.api().change).mockImplementationOnce(() => new Promise(() => undefined));
    const { store } = await opened(plans, 'u-alice', { change });
    const sent = store.send([rename(store, T1, 'Late')]);
    await settle(29_000);
    expect(change).toHaveBeenCalledTimes(1);
    await settle(3_000);
    expect((await sent).ok).toBe(true);
    expect(change.mock.calls[1]?.[0].id).toBe(change.mock.calls[0]?.[0].id);
  });

  it('waits for a server that is starting again, but not for one that refuses', async () => {
    const plans = server();
    const busy = new ApiProblem({ status: 502, title: '', code: 'http.error', detail: '', params: {} });
    const broken = new ApiProblem({ status: 500, title: '', code: 'http.error', detail: '', params: {} });
    const change = vi.fn(plans.api().change).mockRejectedValueOnce(busy).mockRejectedValueOnce(broken);
    const { store } = await opened(plans, 'u-alice', { change });
    const sent = store.send([rename(store, T1, 'Busy')]);
    await settle(1_000);
    expect(await sent).toMatchObject({ ok: false, problem: { status: 500 } });
    expect(change).toHaveBeenCalledTimes(2);
  });

  it('doesn’t take somebody else’s change for its own when it is sent again', async () => {
    const plans = server();
    const real = plans.api();
    let times = 0;
    const { store } = await opened(plans, 'u-alice', {
      change: async (body, signal) => {
        times += 1;
        const answer = await real.change(body, signal);
        if (times > 1) return answer;
        plans.change('u-ben', newId(), [{ op: 'task.change', id: T1, version: 2, name: 'Ben' }]);
        throw lost();
      },
    });
    const first = store.send([rename(store, T1, 'Alice')]);
    // Made before she could know of Ben's.
    const second = store.send([rename(store, T1, 'Alice again')]);
    await settle(5_000);
    expect((await first).ok).toBe(true);
    expect(await second).toMatchObject({ ok: false, conflict: { name: 'Ben' } });
    expect(named(store)[0]).toBe('Ben');
  });
});

describe('a refusal', () => {
  it('names the task that somebody else changed, and shows it as it is now', async () => {
    const plans = server();
    const { store } = await opened(plans);
    plans.change('u-ben', newId(), [{ op: 'task.change', id: T1, version: 1, name: 'Ben' }]);
    const sent = store.send([rename(store, T1, 'Alice')]);
    await settle();
    const result = await sent;
    expect(result).toMatchObject({
      ok: false,
      problem: { code: 'products.gantt_task_changed' },
      conflict: { name: 'Ben', count: 1, group: null, tasks: [{ id: T1, version: 2 }] },
    });
    expect(store.state).toMatchObject({ revision: 6, saving: false });
    expect(named(store)[0]).toBe('Ben');
  });

  it('names the group that would have gone with somebody else’s task in it', async () => {
    const params = { name: 'New', count: 2, inside: 'yes', group: 'Phase', tasks: [] };
    const refused = new ApiProblem(problem(409, 'products.gantt_task_changed', { params }));
    const { store } = await opened(server(), 'u-alice', { change: () => Promise.reject(refused) });
    const sent = store.send([{ op: 'task.delete', id: T1, version: 1 }]);
    await settle();
    expect(await sent).toMatchObject({ ok: false, conflict: { name: 'New', count: 2, group: 'Phase' } });
  });

  it('names each operation at fault, and lets the next change go', async () => {
    const plans = server();
    const { store } = await opened(plans);
    plans.change('u-ben', newId(), [{ op: 'task.delete', id: T2, version: 1 }]);
    const first = store.send([rename(store, T1, 'Alice'), rename(store, T2, 'Gone')]);
    const second = store.send([rename(store, T3, 'Third')]);
    await settle();
    expect(await first).toMatchObject({
      ok: false,
      conflict: null,
      faults: [{ operation: 1, field: 'id', code: 'products.gantt_task_gone' }],
    });
    expect((await second).ok).toBe(true);
    expect(named(store)).toEqual(['Task 1', 'Third']);
  });

  it('reads the plan anew when the reader may not change it any more', async () => {
    const plans = server();
    const refused = new ApiProblem(problem(403, 'products.gantt_not_allowed'));
    const { store } = await opened(plans, 'u-alice', { change: () => Promise.reject(refused) });
    plans.plan.own_role = 'viewer';
    const sent = store.send([rename(store, T1, 'Alice')]);
    await settle();
    expect(await sent).toMatchObject({ ok: false, problem: { code: 'products.gantt_not_allowed' } });
    expect(store.state.plan?.own_role).toBe('viewer');
  });

  it('says nothing once the session has ended, and sends nothing more', async () => {
    const over = new ApiProblem(problem(401, 'auth.required'), true);
    const { store, api } = await opened(server(), 'u-alice', { change: () => Promise.reject(over) });
    const results = [store.send([rename(store, T1, 'A')]), store.send([rename(store, T2, 'B')])];
    await settle();
    for (const result of await Promise.all(results)) expect(result).toMatchObject({ ok: false, problem: null });
    expect(api.change).toHaveBeenCalledTimes(1);
  });
});

describe('undo and redo', () => {
  it('take back the reader’s last change and make it again, each with an id of its own', async () => {
    const plans = server();
    const { store, api } = await opened(plans);
    expect(store.state).toMatchObject({ canUndo: false, canRedo: false });
    void store.send([rename(store, T1, 'Alice')]);
    const undone = store.undo(); // pressed before the change was saved
    await settle();
    expect(await undone).toMatchObject({ ok: true, undone: { kind: 'edit', revision: 6 } });
    expect(named(store)[0]).toBe('Task 1');
    expect(store.state).toMatchObject({ canUndo: false, canRedo: true });
    const again = store.redo();
    await settle();
    expect((await again).ok).toBe(true);
    expect(named(store)[0]).toBe('Alice');
    expect(store.state).toMatchObject({ canUndo: true, canRedo: false });
    expect(api.undo.mock.calls[0]?.[0].id).not.toBe(api.redo.mock.calls[0]?.[0].id);
  });

  it('are sent again with the same id after a lost answer', async () => {
    const plans = server();
    const real = plans.api();
    let times = 0;
    const { store, api } = await opened(plans, 'u-alice', {
      undo: async (body, signal) => {
        const answer = await real.undo(body, signal);
        times += 1;
        if (times === 1) throw lost();
        return answer;
      },
    });
    void store.send([rename(store, T1, 'One')]);
    void store.send([rename(store, T2, 'Two')]);
    const undone = store.undo();
    await settle(3_000);
    expect((await undone).ok).toBe(true);
    expect(api.undo.mock.calls[1]?.[0]).toEqual(api.undo.mock.calls[0]?.[0]);
    expect(named(store)).toEqual(['One', 'Task 2', 'Task 3']);
  });

  it('say why they can’t be', async () => {
    const { store } = await opened(server());
    const undone = store.undo();
    await settle();
    expect(await undone).toMatchObject({ ok: false, problem: { code: 'products.gantt_nothing_to_undo' }, stuck: null });
  });

  it('leave out a change that somebody else’s stands in the way of, when asked to', async () => {
    const plans = server();
    const { store, api } = await opened(plans);
    void store.send([rename(store, T2, 'Two')]);
    void store.send([rename(store, T1, 'One')]);
    await settle();
    plans.change('u-ben', newId(), [{ op: 'task.change', id: T1, version: 2, name: 'Ben’s' }]);
    const refused = store.undo();
    await settle();
    const { stuck } = (await refused) as NotSaved;
    expect(stuck).toBe(plans.log[1]?.id);
    const skipped = store.undo(stuck ?? undefined);
    await settle();
    expect((await skipped).ok).toBe(true);
    expect(api.undo.mock.calls.map(([body]) => body.skip)).toEqual([undefined, stuck]);
    expect(named(store)).toEqual(['Ben’s', 'Task 2', 'Task 3']);
  });

  it('name the change where the plan itself could not be so any more', async () => {
    const errors = [{ code: 'products.gantt_link_circle', path: [], params: { change: 'c1' } }];
    const { store } = await opened(server(), 'u-alice', {
      undo: () => Promise.reject(new ApiProblem(problem(422, 'validation_failed', { errors }))),
    });
    const undone = store.undo();
    await settle();
    expect(await undone).toMatchObject({ ok: false, stuck: 'c1' });
  });
});

describe('what others do', () => {
  it('comes in with the event of a later revision, several of them in one read', async () => {
    const plans = server();
    const { store, api } = await opened(plans);
    for (const [n, id] of [T1, T2, T3].entries()) {
      plans.change('u-ben', newId(), [{ op: 'task.change', id, version: 1, name: `Ben ${n}` }]);
      store.heard({ revision: 6 + n });
    }
    await settle();
    expect(named(store)).toEqual(['Ben 0', 'Ben 1', 'Ben 2']);
    expect(api.since.mock.calls.length).toBeLessThanOrEqual(2);
    expect(api.read).not.toHaveBeenCalled();
  });

  it('isn’t read again for the event of the reader’s own change', async () => {
    const { store, api } = await opened(server());
    void store.send([rename(store, T1, 'Alice')]);
    await settle();
    store.heard({ revision: 6 });
    await settle();
    expect(api.since).not.toHaveBeenCalled();
    expect(api.read).not.toHaveBeenCalled();
  });

  it('shows the plan’s new name after the same revision again', async () => {
    const plans = server();
    const { store, api } = await opened(plans);
    void store.send([rename(store, T1, 'Alice')]);
    await settle();
    store.heard({ revision: 6 });
    plans.plan.name = 'Renamed';
    store.heard({ revision: 6 });
    await settle();
    expect(store.state.plan?.name).toBe('Renamed');
    expect(api.read).toHaveBeenCalledTimes(1);
  });

  it.each([{ open: true }, { user: 'u-alice' }])(
    'ends with %o once the plan isn’t there for the reader',
    async (told) => {
      const plans = server();
      const { store } = await opened(plans);
      plans.deleted = true;
      store.heard({ revision: 5, ...told });
      await settle();
      expect(store.state).toMatchObject({ phase: 'gone', plan: null, tasks: [], links: [], revision: 0 });
      expect(await store.send([])).toMatchObject({ ok: false, problem: { code: 'products.not_a_gantt_plan' } });
    },
  );

  it('stays for somebody who still has a place in a plan that was closed', async () => {
    const plans = server();
    const { store } = await opened(plans);
    plans.plan.access = 'restricted';
    store.heard({ revision: 5, open: true });
    await settle();
    expect(store.state).toMatchObject({ phase: 'ready', plan: { access: 'restricted' } });
  });

  it('refuses what still waits when the plan goes', async () => {
    const plans = server();
    const { store } = await opened(plans);
    plans.deleted = true;
    const results = [store.send([rename(store, T1, 'A')]), store.send([rename(store, T2, 'B')])];
    await settle();
    for (const result of await Promise.all(results))
      expect(result).toMatchObject({ ok: false, problem: { status: 404 } });
    expect(store.state).toMatchObject({ phase: 'gone', saving: false });
  });

  it('loads the whole plan where the history doesn’t reach', async () => {
    const plans = server();
    const { store, api } = await opened(plans);
    plans.change('u-ben', newId(), [{ op: 'task.change', id: T1, version: 1, name: 'Ben' }]);
    plans.change('u-ben', newId(), [{ op: 'task.delete', id: T2, version: 1 }]);
    plans.first = 7;
    plans.log = [];
    store.check();
    await settle();
    expect(api.read).toHaveBeenCalledTimes(1);
    expect(named(store)).toEqual(['Ben', 'Task 3']);
    expect(store.state.revision).toBe(7);
  });

  it('is asked for again when the read got no answer', async () => {
    const plans = server();
    const since = vi.fn(plans.api().since).mockRejectedValueOnce(lost());
    const { store } = await opened(plans, 'u-alice', { since });
    plans.change('u-ben', newId(), [{ op: 'task.change', id: T1, version: 1, name: 'Ben' }]);
    store.heard({ revision: 6 });
    await settle();
    expect(store.state).toMatchObject({ offline: true, revision: 5 });
    await settle(1_000);
    expect(store.state).toMatchObject({ offline: false, revision: 6 });
  });

  it('tells of changes from before a new stream only through the whole plan', async () => {
    const plans = server();
    const { store } = await opened(plans);
    plans.change('u-ben', newId(), [{ op: 'task.change', id: T1, version: 1, name: 'Ben' }]);
    store.load(); // the stream lost its place, and a new one began
    await settle();
    expect(store.state).toMatchObject({ phase: 'ready', revision: 6 });
    // The first event of this stream, with the revision that was read: it can only be of the plan itself.
    plans.plan.name = 'Renamed';
    store.heard({ revision: 6 });
    await settle();
    expect(store.state.plan?.name).toBe('Renamed');
  });
});

describe('answers out of order', () => {
  it('never put an older plan over a newer one', async () => {
    const plans = server();
    const late = held<Change>();
    const { store } = await opened(plans, 'u-alice', { change: () => late.promise });
    const body = [rename(store, T1, 'Alice')];
    const sent = store.send(body);
    await settle();
    const answer = plans.change('u-alice', newId(), body); // 6
    plans.change('u-ben', newId(), [{ op: 'task.change', id: T1, version: 2, name: 'Ben' }]); // 7
    store.heard({ revision: 6 });
    store.heard({ revision: 7 });
    await settle();
    late.give(answer);
    await settle();
    expect((await sent).ok).toBe(true);
    expect(named(store)[0]).toBe('Ben');
    expect(store.state.revision).toBe(7);
  });

  it('keep a name that was saved while the whole plan was being read', async () => {
    const plans = server();
    const late = held<void>();
    const { store, api, real } = await opened(plans);
    api.read.mockImplementationOnce(async (signal) => {
      const old = await real.read(signal);
      await late.promise;
      return old;
    });
    store.heard({ revision: 5 });
    await settle();
    plans.plan.name = 'Saved';
    store.put({ ...plans.plan });
    expect(store.state.plan?.name).toBe('Saved');
    late.give();
    await settle();
    expect(store.state.plan?.name).toBe('Saved');
  });
});

describe('a page that was left', () => {
  it('draws nothing more, and still sends what was changed', async () => {
    const plans = server();
    const real = plans.api();
    const first = held<void>();
    const { store } = await opened(plans, 'u-alice', {
      change: async (body, signal) => {
        await first.promise;
        return real.change(body, signal);
      },
    });
    const listener = vi.fn();
    store.subscribe(listener);
    const results = [store.send([rename(store, T1, 'One')]), store.send([rename(store, T1, 'Two')])];
    await settle();
    const shown = store.state;
    listener.mockClear();
    store.close();
    first.give();
    await settle();
    expect((await Promise.all(results)).map((result) => result.ok)).toEqual([true, true]);
    expect(plans.tasks.get(T1)?.name).toBe('Two');
    expect(listener).not.toHaveBeenCalled();
    expect(store.state).toBe(shown);
  });

  it('keeps trying without a connection, as the page said, and tells when nothing waits any more', async () => {
    const plans = server();
    let online = false;
    const { store } = await opened(plans, 'u-alice', {
      change: async (body) => {
        if (!online) throw lost();
        return plans.change('u-alice', body.id, body.operations);
      },
    });
    const sent = store.send([rename(store, T1, 'One')]);
    const empty = vi.fn();
    void store.close().then(empty);
    await settle(600_000);
    expect(empty).not.toHaveBeenCalled();
    online = true;
    store.retry();
    await settle();
    expect(await sent).toMatchObject({ ok: true });
    expect(plans.tasks.get(T1)?.name).toBe('One');
    expect(empty).toHaveBeenCalled();
  });

  it.each([
    [true, 1],
    [false, 0],
  ])('waits while nobody is signed in, and sends only for its own person (%s)', async (back, times) => {
    const plans = server();
    let same: boolean | null = true;
    const { store, api } = await opened(plans, 'u-alice', { change: async () => Promise.reject(lost()) }, () => same);
    const sent = [store.send([rename(store, T1, 'One')]), store.send([rename(store, T2, 'Two')])];
    const empty = vi.fn();
    void store.close().then(empty);
    await settle();
    same = null;
    api.change.mockClear();
    api.change.mockImplementation(async (body) => plans.change('u-alice', body.id, body.operations));
    await settle(600_000);
    expect(api.change).not.toHaveBeenCalled();
    expect(empty).not.toHaveBeenCalled();
    same = back;
    await settle(60_000);
    expect(api.change).toHaveBeenCalledTimes(2 * times);
    expect((await Promise.all(sent)).map(({ ok }) => ok)).toEqual([back, back]);
    expect(empty).toHaveBeenCalled();
  });

  it('says so at every change, once the tab is somebody else’s', async () => {
    const plans = server();
    let same = true;
    const { store, api } = await opened(plans, 'u-alice', {}, () => same);
    same = false;
    for (const name of ['One', 'Two']) {
      const refused = await store.send([rename(store, T1, name)]);
      expect(refused).toMatchObject({ ok: false, problem: { code: 'csrf.failed' } });
    }
    expect(await store.undo()).toMatchObject({ ok: false, problem: { code: 'csrf.failed' } });
    expect(api.change).not.toHaveBeenCalled();
    expect(api.undo).not.toHaveBeenCalled();
  });

  it('reads nothing more', async () => {
    const plans = server();
    const late = held<void>();
    const { store, api, real } = await opened(plans);
    api.since.mockImplementationOnce(async (revision, signal) => {
      await late.promise;
      return real.since(revision, signal);
    });
    plans.change('u-ben', newId(), [{ op: 'task.change', id: T1, version: 1, name: 'Ben' }]);
    store.heard({ revision: 6 });
    await settle();
    store.close();
    late.give();
    store.heard({ revision: 6 });
    store.check();
    await settle(60_000);
    expect(named(store)[0]).toBe('Task 1');
    expect(api.since).toHaveBeenCalledTimes(1);
    expect(api.read).not.toHaveBeenCalled();
  });
});

describe('the order of the table', () => {
  it('has each group before what is in it, by place', () => {
    const tasks = [
      taskOut(1, { position: 20 }),
      taskOut(2, { parent_id: T1, position: 9 }),
      taskOut(3, { position: 10 }),
      taskOut(4, { parent_id: T1, position: 3 }),
      taskOut(5, { parent_id: T2, position: 1 }),
      // Nothing is left out, not even what is in a group that isn't here.
      taskOut(6, { parent_id: taskId(99), position: 30 }),
    ];
    expect(inOrder(tasks).map((task) => task.name)).toEqual([
      'Task 3',
      'Task 1',
      'Task 4',
      'Task 2',
      'Task 5',
      'Task 6',
    ]);
  });
});

/** A small generator of its own, so that a seed that fails fails again. */
function dice(seed: number) {
  let at = seed * 2654435761;
  return (below: number) => {
    at = (at + 0x6d2b79f5) | 0;
    let x = Math.imul(at ^ (at >>> 15), 1 | at);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) % below;
  };
}

/**
 * Two people and one plan: whatever they do, in whichever order the answers and the events come, and however often the
 * connection drops, before the server had the request or after.
 */
describe('two stores on one server', () => {
  it.each(Array.from({ length: 150 }, (_, seed) => seed))('end up with what the server has (%i)', async (seed) => {
    const roll = dice(seed + 1);
    const plans = server(1, 2, 3, 4);
    let down = false;
    const wait = (most: number) => new Promise<void>((resolve) => setTimeout(resolve, roll(most)));
    /** Drops requests on their way in, or answers on their way out. */
    const shaky = <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
      vi.fn(async (...args: A): Promise<R> => {
        await wait(400);
        if (down || roll(6) === 0) throw lost();
        const answer = await call(...args);
        await wait(400);
        if (down || roll(6) === 0) throw lost();
        return answer;
      });
    const stores: PlanStore[] = [];
    /** Changes that took away a name somebody else had given since, and that their person hadn't seen. */
    const overwritten: string[] = [];
    const people = ['u-alice', 'u-ben'].map((user) => {
      const real = plans.api(user);
      const events: number[] = [];
      const tell = async (revision: number) => {
        events.push(revision);
        await wait(600);
        store.heard({ revision: events.shift() ?? 0 }); // in their order, late
      };
      const store = createPlanStore({
        read: shaky(real.read),
        since: shaky(real.since),
        change: shaky(async (body, signal) => {
          const names = new Map([...plans.tasks].map(([id, task]) => [id, task.name]));
          /** Who changed the task's name last: an undo brings back a name that says nothing of who did it. */
          const renamedBy = (id: string) =>
            plans.log.findLast(({ tasks }) => {
              const [was, is] = tasks.get(id) ?? [];
              return was?.name !== is?.name;
            })?.user ?? user;
          const last = new Map([...names.keys()].map((id) => [id, renamedBy(id)]));
          const before = plans.plan.revision;
          const answer = await real.change(body, signal);
          if (plans.plan.revision === before) return answer;
          for (const operation of body.operations) {
            if (operation.op !== 'task.change') continue;
            // Each name ends with the one that was seen; the reader's own changes may have followed it since.
            const was = (names.get(operation.id) ?? '').split(' < ')[0] ?? '';
            const seen = operation.name?.split(' < ')[1];
            if (was !== seen && last.get(operation.id) !== user) overwritten.push(`${operation.name} over ${was}`);
          }
          for (const person of people) void person.tell(plans.plan.revision);
          return answer;
        }),
        undo: shaky(async (body, signal) => {
          const before = plans.plan.revision;
          const answer = await real.undo(body, signal);
          if (plans.plan.revision > before) for (const person of people) void person.tell(plans.plan.revision);
          return answer;
        }),
        redo: shaky(real.redo),
      });
      stores.push(store);
      return { user, store, tell };
    });
    for (const { store } of people) store.load();
    await settle(20_000);
    while (stores.some(({ state }) => state.phase !== 'ready')) {
      for (const { state, load } of stores) if (state.phase === 'failed') load();
      await settle(60_000);
    }

    const stuck = new Map<string, string | null>();
    const sent: { result: Promise<Result>; id: string | null }[] = [];
    let made = 100;
    for (let step = 0; step < 25; step += 1) {
      const person = people[roll(2)] as (typeof people)[number];
      const { store, user } = person;
      if (roll(10) === 0) down = !down;
      const tasks = store.state.tasks;
      const task = tasks[roll(Math.max(tasks.length, 1))];
      const kind = roll(8);
      if (kind === 0) {
        made += 1;
        const id = taskId(made);
        const parent_id = task && roll(3) === 0 ? task.id : null;
        sent.push({ id, result: store.send([{ op: 'task.add', id, name: `${user} ${made}`, parent_id }]) });
      } else if (kind === 1) {
        const result = store.undo(stuck.get(user) ?? undefined);
        void result.then((undone) => stuck.set(user, undone.ok ? null : undone.stuck));
        sent.push({ id: null, result });
      } else if (task && kind === 2) {
        sent.push({ id: null, result: store.send([{ op: 'task.delete', id: task.id, version: task.version }]) });
      } else if (task && kind === 3) {
        sent.push({
          id: null,
          result: store.send([{ op: 'task.move', id: task.id, version: task.version, after_id: null }]),
        });
      } else if (task) {
        const name = `${user} ${step} < ${task.name.split(' < ')[0]}`;
        sent.push({ id: null, result: store.send([rename(store, task.id, name)]) });
      }
      await settle(roll(900));
    }
    down = false;
    for (const { store } of people) store.retry();
    await settle(600_000);

    const results = await Promise.all(sent.map(({ result }) => result));
    // Every change that was accepted was saved, and saved once.
    expect(results.filter((result) => result.ok)).toHaveLength(plans.log.length);
    expect(new Set(plans.log.map((kept) => kept.id)).size).toBe(plans.log.length);
    for (const { store, user } of people) {
      const { tasks, links, revision } = plans.read(user);
      expect(store.state).toMatchObject({ phase: 'ready', saving: false, offline: false, revision });
      expect(store.state.tasks).toEqual(tasks);
      expect(store.state.links).toEqual(links);
    }
    expect(overwritten).toEqual([]);
  });
});
