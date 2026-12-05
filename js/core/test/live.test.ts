import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { endingProblem, Throttle } from '../src/views/live';

describe('Throttle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs at once, then at most once an interval, with one run for the calls that waited', () => {
    const run = vi.fn();
    const throttle = new Throttle(run, 1000);
    throttle.call();
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(300);
    throttle.call();
    throttle.call();
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(699);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(2); // a second after the first
    vi.advanceTimersByTime(5000);
    expect(run).toHaveBeenCalledTimes(2);
    throttle.call();
    expect(run).toHaveBeenCalledTimes(3); // long enough since the last: at once
  });

  it('forgets a waiting run when cancelled', () => {
    const run = vi.fn();
    const throttle = new Throttle(run, 1000);
    throttle.call();
    throttle.call();
    throttle.cancel();
    vi.advanceTimersByTime(2000);
    expect(run).toHaveBeenCalledTimes(1);
    throttle.call();
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('endingProblem', () => {
  it('says why a stream stopped for good, as the server would have', () => {
    expect(endingProblem('forbidden')).toMatchObject({ code: 'forbidden', status: 403 });
    expect(endingProblem('gone')).toMatchObject({ code: 'not_found', status: 404 });
    expect(endingProblem('failed')).toMatchObject({ code: 'unknown' });
  });
});
