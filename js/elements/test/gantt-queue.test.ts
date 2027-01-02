/**
 * The one queue every change to the chart goes through (M12 spec §5.3): nothing reaches the chart between pointer down
 * and pointer up, nor while a bar waits for its answer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Plan } from '../src/gantt/model';
import { type Accepted, type Batch, ChangeQueue } from '../src/gantt/queue';
import type { GanttTask } from '../src/gantt/types';

const PATIENCE = 30_000;
const DROPPED: Accepted = { start: '2027-03-04', end: '2027-03-06', duration: 2 };

function task(id: string, more: Partial<GanttTask> = {}): GanttTask {
  return {
    id,
    parentId: null,
    name: id.toUpperCase(),
    milestone: false,
    group: false,
    start: '2027-03-01',
    end: '2027-03-03',
    duration: 2,
    progress: 0,
    critical: false,
    late: false,
    parked: false,
    editable: true,
    color: null,
    deadline: null,
    ...more,
  };
}

describe('the queue', () => {
  let batches: Batch[];
  let queue: ChangeQueue;
  let apply: (batch: Batch) => Promise<void> | void;
  const said: string[] = [];
  /** Lets everything that was started come to its end, without time passing. */
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const ids = (batch: Batch | undefined) => [...(batch?.tasks.keys() ?? [])];
  const wait = (id: string | null, more: { dropped?: Accepted; end?: (ok: boolean) => void | Promise<void> } = {}) =>
    queue.wait(id, {
      answered: (ok, message, why) => said.push([why, ok ? 'yes' : 'no', message].filter(Boolean).join(' ')),
      ...more,
    });

  beforeEach(() => {
    vi.useFakeTimers();
    batches = [];
    said.length = 0;
    apply = (batch) => void batches.push(batch);
    queue = new ChangeQueue({ apply: (batch) => apply(batch), patience: PATIENCE });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('applies at once when nothing is going on, and what comes together in one', async () => {
    queue.add({ tasks: [task('a')] });
    queue.add({ tasks: [task('b')], deletedLinks: ['l'] });
    await settle();
    expect(batches).toHaveLength(1);
    expect(ids(batches[0])).toEqual(['a', 'b']);
    expect([...(batches[0]?.deletedLinks ?? [])]).toEqual(['l']);
  });

  it('tells when a change is on the chart', async () => {
    queue.press();
    let there = false;
    void queue.add({ tasks: [task('a')] }).then(() => {
      there = true;
    });
    await settle();
    expect(there).toBe(false);
    queue.release();
    await settle();
    expect(there).toBe(true);
  });

  it('keeps every change between pointer down and pointer up, the last word for each task counting', async () => {
    queue.press('a');
    queue.add({ tasks: [task('a', { start: '2027-03-02' })] });
    queue.add({ tasks: [task('b')] });
    queue.add({ tasks: [task('a', { start: '2027-03-03' })] });
    await settle();
    expect(batches).toEqual([]);
    queue.release();
    await settle();
    expect(batches).toHaveLength(1);
    expect(batches[0]?.tasks.get('a')?.start).toBe('2027-03-03');
    expect(ids(batches[0])).toContain('b');
  });

  it('keeps a change for the bar that waits, and for every other bar, until the answer', async () => {
    const done = wait('a', { dropped: DROPPED });
    queue.add({ tasks: [task('a', { start: '2027-03-05' }), task('b')] });
    await settle();
    expect(batches).toEqual([]);
    done(true);
    await settle();
    expect(batches).toHaveLength(1);
    expect(ids(batches[0]).sort()).toEqual(['a', 'b']);
    // The server's dates count, not those of the drop.
    expect(batches[0]?.tasks.get('a')?.start).toBe('2027-03-05');
    expect(batches[0]?.settled.get('a')).toBe(null);
  });

  it('takes the dates of the drop when a yes brings none, and none of them after a no', async () => {
    wait('a', { dropped: DROPPED })(true);
    await settle();
    expect(batches[0]?.settled.get('a')).toEqual(DROPPED);
    wait('a', { dropped: DROPPED })(false, 'Held by Foundation');
    await settle();
    expect(batches[1]?.settled.get('a')).toBe(null);
    expect(said).toEqual(['yes', 'no Held by Foundation']);
  });

  it('never adds back a task that was deleted while its bar was dragged or waited', async () => {
    queue.press('a');
    queue.add({ deletedTasks: ['a'] });
    const done = wait('a', { dropped: DROPPED });
    queue.release();
    queue.add({ tasks: [task('a', { start: '2027-03-04' }), task('b')] });
    done(true);
    await settle();
    expect(batches).toHaveLength(1);
    expect([...(batches[0]?.deletedTasks ?? [])]).toEqual(['a']);
    expect(ids(batches[0])).toEqual(['b']);
    expect(batches[0]?.settled.has('a')).toBe(false);
  });

  it('nor one whose group was deleted meanwhile', async () => {
    queue = new ChangeQueue({ apply: (batch) => apply(batch), patience: PATIENCE, above: () => ['phase'] });
    const done = wait('a', { dropped: DROPPED });
    queue.add({ deletedTasks: ['phase'] });
    queue.add({ tasks: [task('a')] });
    done(true);
    await settle();
    expect(ids(batches[0])).toEqual([]);
    expect(batches[0]?.settled.has('a')).toBe(false);
  });

  it.each([
    { way: 'into', id: 'c', to: { parentId: 'p', afterId: 'a' }, left: [] },
    { way: 'out of', id: 'a', to: { parentId: null, afterId: 'c' }, left: ['c', 'a'] },
  ])('counts a bare yes to a move $way a group before that group’s deletion', async ({ id, to, left }) => {
    const plan = new Plan();
    queue = new ChangeQueue({ apply: (batch) => void plan.change(batch), above: (one) => plan.above(one) });
    queue.replace({ tasks: [task('p', { group: true }), task('a', { parentId: 'p' }), task('c')] });
    await settle();
    const done = wait(id, { dropped: to });
    queue.add({ deletedTasks: ['p'] });
    done(true);
    await settle();
    expect(plan.children(null)).toEqual(left);
  });

  it('says when a step failed or took too long, and only then', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = vi.fn();
    queue = new ChangeQueue({ apply: (batch) => apply(batch), failed });
    queue.add({ tasks: [task('a')] });
    await settle();
    expect(failed).not.toHaveBeenCalled();
    apply = () => {
      throw new Error('broken');
    };
    queue.add({ tasks: [task('a')] });
    await settle();
    expect(failed).toHaveBeenCalledTimes(1);
    apply = () => new Promise<void>(() => {});
    queue.add({ tasks: [task('a')] });
    await vi.advanceTimersByTimeAsync(5000);
    expect(failed).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });

  it('adds back a deleted task when somebody took the deletion back', async () => {
    queue.add({ deletedTasks: ['a'] });
    queue.add({ tasks: [task('a')] });
    await settle();
    expect(ids(batches[0])).toEqual(['a']);
    expect([...(batches[0]?.deletedTasks ?? [])]).toEqual([]);
  });

  it('waits for all answers, in whatever order they come', async () => {
    const first = wait('a', { dropped: DROPPED });
    const second = wait('b', { dropped: DROPPED });
    queue.add({ tasks: [task('c')] });
    second(false, 'No');
    await settle();
    expect(batches).toEqual([]);
    expect(said).toEqual(['no No']); // what the reader is told doesn't wait
    first(true);
    await settle();
    expect(batches).toHaveLength(1);
    expect(batches[0]?.settled).toEqual(
      new Map([
        ['a', DROPPED],
        ['b', null],
      ]),
    );
    expect(ids(batches[0])).toEqual(['c']);
  });

  it('waits for the pointer too when the answer comes while another bar is dragged', async () => {
    const done = wait('a', { dropped: DROPPED });
    queue.press('b');
    done(false);
    await settle();
    expect(batches).toEqual([]);
    queue.release();
    await settle();
    expect(batches[0]?.settled.get('a')).toBe(null);
  });

  it('hears only the first of two answers', async () => {
    const end = vi.fn();
    const done = wait('a', { dropped: DROPPED, end });
    done(false, 'No');
    done(true);
    done(false, 'Again');
    await settle();
    expect(said).toEqual(['no No']);
    expect(end).toHaveBeenCalledTimes(1);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.settled.get('a')).toBe(null);
  });

  it('gives up on an answer that never comes, and goes on', async () => {
    const end = vi.fn();
    wait('a', { dropped: DROPPED, end });
    queue.add({ tasks: [task('b')] });
    await vi.advanceTimersByTimeAsync(PATIENCE - 1);
    expect(batches).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(said).toEqual(['silence no']);
    expect(end).toHaveBeenCalledWith(false);
    expect(ids(batches[0])).toEqual(['b']);
    expect(batches[0]?.settled.get('a')).toBe(null);
  });

  it('still takes a yes that comes after it gave up, unless newer dates came meanwhile', async () => {
    const a = wait('a', { dropped: DROPPED });
    const b = wait('b', { dropped: DROPPED });
    await vi.advanceTimersByTimeAsync(PATIENCE);
    queue.add({ tasks: [task('b', { start: '2027-04-01' })] });
    await settle();
    batches.length = 0;
    a(true);
    b(true);
    await settle();
    expect(batches).toHaveLength(1);
    expect(batches[0]?.settled).toEqual(new Map([['a', DROPPED]]));
    expect(said.slice(2)).toEqual(['late yes', 'late yes']);
  });

  it('keeps both of two values typed for one task, and only the one the host agreed to', async () => {
    const name = wait('a', { dropped: { name: 'New', cells: { owner: 'ada' } } });
    const cost = wait('a', { dropped: { cells: { cost: '5' } } });
    const late = wait('a', { dropped: { progress: 50 } });
    name(true);
    cost(true);
    late(false, 'No');
    await settle();
    expect(batches).toHaveLength(1);
    expect(batches[0]?.settled).toEqual(new Map([['a', { name: 'New', cells: { owner: 'ada', cost: '5' } }]]));
  });

  it('ends what was drawn before it applies the changes', async () => {
    const order: string[] = [];
    apply = () => void order.push('applied');
    const done = wait(null, { end: (ok) => void order.push(`ended ${ok}`) });
    queue.add({ tasks: [task('new')] });
    done(true);
    await settle();
    expect(order).toEqual(['ended true', 'applied']);
  });

  it('draws the changes also when what was drawn before ends with an error, or never', async () => {
    const complain = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fails = wait('a', {
      end: () => {
        throw new Error('the widget is gone');
      },
    });
    queue.add({ tasks: [task('b')] });
    fails(true);
    await settle();
    expect(batches).toHaveLength(1);
    expect(complain).toHaveBeenCalledTimes(1);
    complain.mockRestore();

    const hangs = wait('a', { end: () => new Promise<void>(() => undefined) });
    queue.add({ tasks: [task('c')] });
    hangs(true);
    await settle();
    expect(batches).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ids(batches[1])).toEqual(['c']);
  });

  it('goes on after a change that never came to its end, as one into a chart that was taken away', async () => {
    apply = () => new Promise<void>(() => undefined);
    queue.add({ tasks: [task('a')] });
    await settle();
    apply = (batch) => void batches.push(batch);
    queue.add({ tasks: [task('b')] });
    await vi.advanceTimersByTimeAsync(5000);
    expect(ids(batches[0])).toEqual(['b']);
  });

  it('applies one after the other, and gathers what comes meanwhile', async () => {
    let free: () => void = () => {};
    apply = (batch) => {
      batches.push(batch);
      return new Promise<void>((resolve) => {
        free = resolve;
      });
    };
    queue.add({ tasks: [task('a')] });
    await settle();
    queue.add({ tasks: [task('b')] });
    queue.add({ tasks: [task('c')] });
    await settle();
    expect(batches).toHaveLength(1);
    free();
    await settle();
    expect(batches).toHaveLength(2);
    expect(ids(batches[1])).toEqual(['b', 'c']);
  });

  it('goes on after a change that failed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    apply = () => {
      throw new Error('broken');
    };
    queue.add({ tasks: [task('a')] });
    await settle();
    expect(error).toHaveBeenCalledTimes(1);
    apply = (batch) => void batches.push(batch);
    queue.add({ tasks: [task('b')] });
    await settle();
    expect(ids(batches[0])).toEqual(['b']);
    error.mockRestore();
  });

  it('a whole new list replaces what waited, and takes what comes after it on top', async () => {
    queue.press();
    queue.add({ tasks: [task('old')], deletedTasks: ['b'], links: [] });
    queue.replace({ tasks: [task('a'), task('b')] });
    queue.add({ tasks: [task('a', { name: 'New' })], deletedTasks: ['b'] });
    queue.release();
    await settle();
    expect(batches[0]?.allTasks?.map((one) => one.id)).toEqual(['a', 'b']);
    expect(ids(batches[0])).toEqual(['a']);
    expect([...(batches[0]?.deletedTasks ?? [])]).toEqual(['b']);
  });

  it('a whole new list is a word on every task in it', async () => {
    const done = wait('a', { dropped: DROPPED });
    queue.replace({ tasks: [task('a', { start: '2027-05-01' })] });
    done(true);
    await settle();
    expect(batches[0]?.settled.get('a')).toBe(null);
  });

  it.each([
    ['apply', () => queue.add({ tasks: [task('a', { start: '2027-04-01' })] })],
    ['a new list', () => queue.replace({ tasks: [task('a', { start: '2027-04-01' })] })],
  ])('lets newer data by %s win over a yes that still waits to be drawn', async (_, newer) => {
    const done = wait('a', { dropped: DROPPED });
    queue.press();
    done(true);
    void newer();
    queue.release();
    await settle();
    expect(batches[0]?.settled.get('a')).toBe(null);
  });

  it('drops a late yes for a drag that a later one of the same task has overtaken, and no other value', async () => {
    const drag = wait('a', { dropped: DROPPED });
    const name = wait('a', { dropped: { name: 'New' } });
    await vi.advanceTimersByTimeAsync(PATIENCE);
    wait('a', { dropped: { start: '2027-03-08' } })(true);
    await settle();
    batches.length = 0;
    drag(true);
    await settle();
    expect(batches).toEqual([]);
    name(true);
    await settle();
    expect(batches[0]?.settled.get('a')).toEqual({ name: 'New' });
  });

  describe('for what changes nothing, such as a scroll', () => {
    let free: boolean;
    const calm = () => {
      free = false;
      void queue.calm().then(() => {
        free = true;
      });
    };

    it('is calm at once, also while a bar waits for its answer', async () => {
      calm();
      await settle();
      expect(free).toBe(true);
      const done = wait('a');
      queue.add({ tasks: [task('b')] });
      calm();
      await settle();
      expect(free).toBe(true);
      expect(batches).toEqual([]);
      done(true);
      await settle();
      expect(batches).toHaveLength(1);
    });

    it('is calm after what is being drawn, and after the pointer is up', async () => {
      let drawn = () => {};
      apply = () =>
        new Promise((resolve) => {
          drawn = resolve;
        });
      queue.add({ tasks: [task('a')] });
      calm();
      await settle();
      expect(free).toBe(false);
      drawn();
      await settle();
      expect(free).toBe(true);
      queue.press();
      calm();
      await settle();
      expect(free).toBe(false);
      queue.release();
      await settle();
      expect(free).toBe(true);
    });
  });

  it('a new look waits as well', async () => {
    queue.press();
    queue.look();
    await settle();
    expect(batches).toEqual([]);
    queue.release();
    await settle();
    expect(batches[0]?.look).toBe(true);
  });
});
