/**
 * Checking as the user edits (M5 spec §4.5): a dry run 400 ms after the last change, a newer one cancelling an older
 * one, and Save cancelling a check that still runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scheduleDryRun } from '../src/form/dryrun';
import { FormModel } from '../src/form/model';
import { B1, fakeController, formRead, json, LAB, SCOPE, storedBooking } from './form-fixtures';

const NOW = () => new Date('2027-01-18T07:12:00Z');

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('scheduleDryRun', () => {
  it('runs 400 ms after the last request, once', async () => {
    const run = vi.fn(async () => 'answer');
    const answers: string[] = [];
    const checks = scheduleDryRun(run, (answer) => answers.push(answer), 400);
    checks.schedule();
    await vi.advanceTimersByTimeAsync(300);
    checks.schedule();
    await vi.advanceTimersByTimeAsync(300);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(run).toHaveBeenCalledTimes(1);
    expect(answers).toEqual(['answer']);
  });

  it('aborts a running check when a newer one starts, and drops its answer even when it comes later', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const signals: AbortSignal[] = [];
    const pending = [first, second];
    const answers: string[] = [];
    const checks = scheduleDryRun(
      (signal) => {
        signals.push(signal);
        return (pending.shift() ?? second).promise;
      },
      (answer) => answers.push(answer),
      400,
    );
    checks.schedule();
    await vi.advanceTimersByTimeAsync(400);
    checks.schedule();
    expect(signals[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(400);
    second.resolve('newer');
    await vi.advanceTimersByTimeAsync(0);
    first.resolve('older');
    await vi.advanceTimersByTimeAsync(0);
    expect(answers).toEqual(['newer']);
  });

  it('cancels a waiting or running check: no answer', async () => {
    const answer = deferred<string>();
    const answers: string[] = [];
    let signal: AbortSignal | undefined;
    const checks = scheduleDryRun(
      (s) => {
        signal = s;
        return answer.promise;
      },
      (a) => answers.push(a),
      400,
    );
    checks.schedule();
    await vi.advanceTimersByTimeAsync(400);
    checks.cancel();
    answer.resolve('late');
    await vi.advanceTimersByTimeAsync(0);
    expect(signal?.aborted).toBe(true);
    expect(answers).toEqual([]);
  });
});

describe('the form’s checks', () => {
  const dryRuns = (requests: Request[]) =>
    requests.filter((request) => new URL(request.url).searchParams.get('dry_run') === 'true');

  function serving(answer: (request: Request) => Response | Promise<Response>) {
    return fakeController((request) => (request.url.includes('/timeline') ? json(formRead()) : answer(request)));
  }

  it('checks a complete new booking 400 ms after it opens, and keeps the answer', async () => {
    const { controller, requests } = serving(() => json({ ...storedBooking({ status: 'confirmed' }), warnings: [] }));
    const model = new FormModel({
      controller,
      timeline: formRead(),
      init: { resources: [{ resourceId: SCOPE }] },
      now: NOW,
    });
    await model.load();
    expect(model.checking).toBe(true);
    await vi.advanceTimersByTimeAsync(399);
    expect(dryRuns(requests)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(dryRuns(requests)).toHaveLength(1);
    expect(dryRuns(requests)[0]?.method).toBe('POST');
    expect([model.checking, model.check?.ok]).toEqual([false, true]);
  });

  it('checks an edit’s changes only, on the version the form shows; nothing while nothing changed', async () => {
    const { controller, requests } = serving(() => json({ ...storedBooking({ version: 4 }), warnings: [] }));
    const model = new FormModel({
      controller,
      timeline: formRead({ bookings: [storedBooking()] }),
      init: { bookingId: B1 },
      now: NOW,
    });
    await model.load();
    await vi.advanceTimersByTimeAsync(1000);
    expect(dryRuns(requests)).toHaveLength(0);
    model.setDescription('Imaging');
    await vi.advanceTimersByTimeAsync(400);
    const [check] = dryRuns(requests);
    expect(check?.method).toBe('PATCH');
    expect(check?.headers.get('if-match')).toBe('"3"');
    expect(await check?.json()).toStrictEqual({ description: 'Imaging' });
  });

  it('doesn’t check an incomplete draft, nor a read-only form', async () => {
    const { controller, requests } = serving(() => json({}));
    const incomplete = new FormModel({ controller, timeline: formRead(), init: {}, now: NOW });
    await incomplete.load();
    const readOnly = new FormModel({
      controller,
      timeline: formRead(),
      init: { resources: [{ resourceId: SCOPE }] },
      readOnly: true,
      now: NOW,
    });
    await readOnly.load();
    await vi.advanceTimersByTimeAsync(1000);
    expect(dryRuns(requests)).toHaveLength(0);
    expect([incomplete.checking, readOnly.checking]).toEqual([false, false]);
  });

  it('forgets the last answer as soon as the draft changes', async () => {
    const { controller } = serving(() => json({ ...storedBooking(), warnings: [] }));
    const model = new FormModel({
      controller,
      timeline: formRead(),
      init: { resources: [{ resourceId: SCOPE }] },
      now: NOW,
    });
    await model.load();
    await vi.advanceTimersByTimeAsync(400);
    expect(model.check?.ok).toBe(true);
    model.setDescription('Imaging');
    expect([model.check, model.checking]).toEqual([undefined, true]);
  });

  it('cancels a running check when the user saves, and saves without dry_run', async () => {
    const check = deferred<Response>();
    const { controller, requests } = serving((request) =>
      new URL(request.url).searchParams.has('dry_run')
        ? check.promise
        : json({ ...storedBooking({ id: 'b-new', booking_type_id: LAB }), warnings: [] }, 201),
    );
    const model = new FormModel({
      controller,
      timeline: formRead(),
      init: { resources: [{ resourceId: SCOPE }] },
      now: NOW,
    });
    await model.load();
    await vi.advanceTimersByTimeAsync(400);
    const saved = await model.save();
    check.resolve(json({ status: 409, title: 'Conflict', code: 'booking.conflict', detail: 'x', params: {} }, 409));
    await vi.advanceTimersByTimeAsync(0);
    expect(saved).toMatchObject({ ok: true, created: true });
    expect(requests.filter((request) => request.method === 'POST')).toHaveLength(2);
    expect(model.check).toBeUndefined();
  });
});
