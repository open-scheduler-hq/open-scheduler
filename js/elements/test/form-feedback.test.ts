/**
 * What a check's answer shows (M5 spec §4.5): refusals under their fields or above the buttons, the conflicts, the
 * warnings, what the booking uses of each quota; and when "Save anyway" and "Send request" show.
 */
import {
  createTranslator,
  type EditResult,
  type Problem,
  type Quota,
  type RejectedOccurrence,
} from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allOverridable, feedbackLines, seriesLines } from '../src/form/feedback';
import { FormModel } from '../src/form/model';
import {
  ANA,
  B1,
  BEN,
  fakeController,
  formRead,
  json,
  LAB,
  LEAVE,
  SCOPE,
  seriesWrite,
  storedBooking,
} from './form-fixtures';

const NOW = () => new Date('2027-01-18T07:12:00Z');
const translator = createTranslator('en', { timeZone: 'Europe/Berlin' });
const QUOTA = 'q-annual';
const quotas = new Map([[QUOTA, { id: QUOTA, name: 'Annual leave', unit: 'days' } as Quota]]);
const context = { translator, read: formRead(), quotas };

function refused(problem: Partial<Problem>): EditResult {
  return {
    ok: false,
    reload: false,
    problem: { status: 422, title: 'x', code: 'validation_failed', detail: 'x', params: {}, ...problem },
  };
}

describe('feedbackLines', () => {
  it('puts a custom field’s problem under the field, and the rest above the buttons', () => {
    const lines = feedbackLines(
      refused({
        errors: [
          { code: 'field.required', path: ['fields', 'reason'], params: {}, overridable: false },
          { code: 'booking.too_short', path: ['end'], params: { min: 'PT1H' }, overridable: true },
        ],
      }),
      context,
    );
    expect(lines).toEqual([
      { tone: 'error', field: 'reason', text: translator.t('field.required', {}, ['fields', 'reason']) },
      { tone: 'error', text: translator.t('booking.too_short', { min: 'PT1H' }, ['end']) },
    ]);
  });

  it('lists each conflict with the resource, the time and the other bookings the user may see', () => {
    const conflict = {
      resource_id: SCOPE,
      start: '2027-01-18T08:00:00Z',
      end: '2027-01-18T09:00:00Z',
      load: 2,
      capacity: 1,
      reject: true,
      booking_ids: [B1],
      private: 0,
      other_workspaces: 0,
    };
    const lines = feedbackLines(
      refused({
        status: 409,
        code: 'booking.conflict',
        params: { resource_id: SCOPE, resource_name: 'Microscope', start: conflict.start, end: conflict.end },
        conflicts: [conflict, { ...conflict, resource_id: ANA, booking_ids: [] }],
      }),
      context,
    );
    // With plain spaces: which narrow ones stand around a dash differs from one ICU to the next.
    expect(lines.map((line) => line.text.replace(/\s+/g, ' '))).toEqual([
      'Microscope is already booked (Jan 18, 2027, 9:00 – 10:00 AM).',
      'Microscope: Jan 18, 2027, 9:00 – 10:00 AM, Calibration',
      'Ana: Jan 18, 2027, 9:00 – 10:00 AM',
    ]);
  });

  it('shows warnings as notes, and what the booking uses of each quota it knows', () => {
    const booking = {
      ...storedBooking({ booking_type_id: LEAVE }),
      warnings: [
        {
          code: 'booking.over_capacity',
          params: { start: '2027-01-18T08:00:00Z', end: '2027-01-18T09:00:00Z', load: 120, capacity: 100 },
          overridden: false,
        },
      ],
      usage: [
        {
          quota_id: QUOTA,
          subject: ANA,
          period_start: '2027-01-01',
          period_end: '2027-12-31',
          amount: 3,
          remaining: 12,
        },
        {
          quota_id: QUOTA,
          subject: BEN,
          period_start: '2027-01-01',
          period_end: '2027-12-31',
          amount: 3,
          remaining: null as unknown as number,
        }, // a server that hides it (M5 spec §3.5)
        { quota_id: 'q-unknown', subject: '', period_start: null, period_end: null, amount: 1, remaining: 4 },
      ],
    };
    const lines = feedbackLines({ ok: true, booking, warnings: booking.warnings }, context);
    expect(lines).toEqual([
      { tone: 'warning', text: translator.t('booking.over_capacity', booking.warnings[0]?.params) },
      {
        tone: 'info',
        text: 'Uses 3 days of Annual leave for Ana (Jan 1, 2027 – Dec 31, 2027): 12 days left after this booking',
      },
      { tone: 'info', text: 'Uses 3 days of Annual leave for Ben (Jan 1, 2027 – Dec 31, 2027)' },
    ]);
  });

  it('names the group whose balance a booking uses (M8 spec §14.9), and the one that is full', () => {
    const line = { period_start: null, period_end: null, amount: 2, remaining: 5 };
    const booking = {
      ...storedBooking({ booking_type_id: LEAVE }),
      warnings: [],
      usage: [
        { ...line, quota_id: 'q-labs', subject: 'lab-a', subject_name: 'Lab A' },
        { ...line, quota_id: 'q-labs', subject: 'lab-b', subject_name: null },
      ],
    };
    const known = context.quotas.get(QUOTA) as Quota;
    const quotas = new Map([['q-labs', { ...known, id: 'q-labs', per: 'group', name: 'Instrument days' } as const]]);
    const lines = feedbackLines({ ok: true, booking, warnings: [] }, { ...context, quotas });
    expect(lines.map((item) => item.text)).toEqual([
      'Uses 2 days of Instrument days for the group Lab A: 5 days left after this booking',
      'Uses 2 days of Instrument days for the group lab-b: 5 days left after this booking',
    ]);
    const full = {
      code: 'quota.exceeded',
      params: { quota_id: 'q-labs', name: 'Instrument days', group_name: 'Lab A' },
    };
    expect(feedbackLines(refused({ errors: [{ ...full, path: [] }] }), context)).toEqual([
      { tone: 'error', text: 'This exceeds “Instrument days” for the group Lab A.' },
    ]);
  });

  it('says once what two of the resources have to be told alike', () => {
    const limit = (at: string) => ({ code: 'booking.concurrent_limit', params: { max: 2, at, scope: 'Team A' } });
    const [first, then] = ['2027-01-18T08:00:00Z', '2027-01-18T09:00:00Z'];
    const warnings = [limit(first), limit(first), limit(then)].map((warning) => ({ ...warning, overridden: false }));
    const saved = feedbackLines({ ok: true, booking: storedBooking(), warnings }, context);
    expect(saved.map((line) => line.text)).toEqual(
      [first, then].map((at) => translator.t('booking.concurrent_limit', limit(at).params)),
    );
    const errors = [0, 1].map((index) => ({ ...limit(first), path: ['resources', index], overridable: true }));
    const problem = { status: 422, title: 'x', code: 'validation_failed', detail: 'x', params: {}, errors } as Problem;
    expect(feedbackLines({ ok: false, problem, reload: false }, context)).toEqual([
      { tone: 'error', text: translator.t('booking.concurrent_limit', limit(first).params) },
    ]);
  });

  it('shows nothing before a check answers', () => {
    expect(feedbackLines(undefined, context)).toEqual([]);
  });
});

describe('allOverridable', () => {
  const item = (overridable: boolean) => ({ code: 'booking.too_short', path: ['end'], params: {}, overridable });

  it('is true only for a refusal every item of which an override lifts', () => {
    const problem = (errors: ReturnType<typeof item>[]) =>
      ({ status: 422, title: 'x', code: 'validation_failed', detail: 'x', params: {}, errors }) as Problem;
    expect(allOverridable(problem([item(true), item(true)]))).toBe(true);
    expect(allOverridable(problem([item(true), item(false)]))).toBe(false);
    expect(allOverridable(problem([]))).toBe(false);
    expect(allOverridable({ ...problem([]), status: 409, code: 'booking.conflict', errors: undefined })).toBe(false);
  });

  it('looks into each refused occurrence of a series', () => {
    const occurrence = (errors: unknown[] | undefined, status = 422) => ({
      recurrence_id: '2027-01-25T08:00:00Z',
      start: '2027-01-25T08:00:00Z',
      end: '2027-01-25T10:00:00Z',
      problem: {
        status,
        code: status === 422 ? 'validation_failed' : 'booking.conflict',
        detail: 'x',
        params: {},
        errors,
      },
    });
    const rejected = (occurrences: unknown[]) =>
      ({ status: 409, title: 'x', code: 'series.rejected', detail: 'x', params: { count: 1 }, occurrences }) as never;
    expect(allOverridable(rejected([occurrence([item(true)]), occurrence([item(true), item(true)])]))).toBe(true);
    expect(allOverridable(rejected([occurrence([item(true)]), occurrence([item(false)])]))).toBe(false);
    expect(allOverridable(rejected([occurrence([item(true)]), occurrence(undefined, 409)]))).toBe(false);
    expect(allOverridable(rejected([]))).toBe(false);
  });
});

describe('the form’s answer to a check', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const tooShort = {
    status: 422,
    title: 'x',
    code: 'validation_failed',
    detail: 'x',
    params: {},
    errors: [{ code: 'booking.too_short', path: ['end'], params: { min: 'PT1H' }, overridable: true }],
  };

  async function checked(actions: string[], answer: (body: Record<string, unknown>) => Response) {
    const bodies: Record<string, unknown>[] = [];
    const { controller } = fakeController(async (request) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      return answer(body);
    });
    const model = new FormModel({
      controller,
      timeline: formRead({ actions: actions as never }),
      init: { bookingTypeId: LAB, resources: [{ resourceId: SCOPE }] },
      now: NOW,
    });
    await model.load();
    await vi.advanceTimersByTimeAsync(400);
    return { model, bodies };
  }

  it('offers Save anyway with override, and checks again with override_rules', async () => {
    const { model, bodies } = await checked(['book', 'override'], (body) =>
      body.override_rules ? json({ ...storedBooking(), warnings: [] }) : json(tooShort, 422),
    );
    expect(model.canOverride).toBe(true);
    model.setOverride(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(bodies.at(-1)).toMatchObject({ override_rules: true });
    expect([model.check?.ok, model.canOverride]).toEqual([true, true]); // stays, so the user can untick it
  });

  it('doesn’t offer it without override', async () => {
    const { model } = await checked(['book'], () => json(tooShort, 422));
    expect(model.canOverride).toBe(false);
  });

  it('reads "Send request" when the check says the booking would wait for approval', async () => {
    const { model } = await checked(['book'], () => json({ ...storedBooking({ status: 'requested' }), warnings: [] }));
    expect(model.saveLabel).toBe('ui.form.request');
  });

  it('guesses the label before the check answers: a new booking of a type that needs approval is a request', async () => {
    const { controller } = fakeController(() => json({}, 500));
    const model = new FormModel({
      controller,
      timeline: formRead(),
      init: { bookingTypeId: LEAVE, resources: [{ resourceId: ANA }] },
      now: NOW,
    });
    await model.load();
    expect(model.saveLabel).toBe('ui.form.request');
    model.setType(LAB);
    expect(model.saveLabel).toBe('ui.form.save');
  });

  it('says when an edit sends a confirmed booking back for approval, and offers to confirm it', async () => {
    const leave = storedBooking({
      booking_type_id: LEAVE,
      status: 'confirmed',
      start: '2027-01-17T23:00:00Z',
      end: '2027-01-18T23:00:00Z',
      resources: [{ resource_id: ANA, amount: 100 }],
      fields: { reason: 'Trip' },
    });
    const read = formRead({
      actions: ['book', 'approve'] as never,
      bookings: [leave],
      allowed: { [B1]: ['update', 'approve'] },
    });
    const { controller } = fakeController((request) =>
      json({ ...leave, status: request.url.includes('dry_run') ? 'requested' : 'confirmed', warnings: [] }),
    );
    const model = new FormModel({ controller, timeline: read, init: { bookingId: B1 }, now: NOW });
    await model.load();
    expect([model.backToApproval, model.showConfirm]).toEqual([false, false]);
    model.setDescription('Longer');
    await vi.advanceTimersByTimeAsync(400);
    expect([model.backToApproval, model.showConfirm, model.saveLabel]).toEqual([true, true, 'ui.form.request']);
  });
});

describe('seriesLines (M5 spec §7.2)', () => {
  const weekly = (n: number) =>
    Array.from({ length: n }, (_, i) => new Date(Date.UTC(2027, 0, 25 + 7 * i, 8)).toISOString());

  it('lists the dates a series makes, in the display zone', () => {
    const lines = seriesLines({ ok: true, series: seriesWrite(weekly(3)) }, context);
    expect(lines).toEqual([
      { tone: 'info', text: 'Makes 3 bookings: Jan 25, 2027, 9:00 AM, Feb 1, 2027, 9:00 AM, and Feb 8, 2027, 9:00 AM' },
    ]);
  });

  it('says a stored series’ change of its template changes its dates, rather than making them', () => {
    const lines = seriesLines({ ok: true, series: seriesWrite(weekly(2)) }, { ...context, changes: true });
    expect(lines).toEqual([
      { tone: 'info', text: 'Changes 2 bookings: Jan 25, 2027, 9:00 AM and Feb 1, 2027, 9:00 AM' },
    ]);
    const de = { ...context, translator: createTranslator('de', { timeZone: 'Europe/Berlin' }), changes: true };
    expect(seriesLines({ ok: true, series: seriesWrite(weekly(1)) }, de)[0]?.text).toMatch(/^Ändert eine Buchung: /);
  });

  it('lists whole days in the zone they’re picked in, not the display zone', () => {
    const newYork = { ...context, translator: createTranslator('en', { timeZone: 'America/New_York' }) };
    const berlinMidnights = ['2027-03-01T23:00:00Z', '2027-03-08T23:00:00Z']; // Tuesdays in Berlin
    const dayTranslator = createTranslator('en', { timeZone: 'Europe/Berlin' });
    const [line] = seriesLines({ ok: true, series: seriesWrite(berlinMidnights) }, { ...newYork, dayTranslator });
    expect(line?.text).toBe('Makes 2 bookings: Mar 2, 2027 and Mar 9, 2027');
  });

  it('lists at most 12 dates, then how many more; days only for a type of whole days', () => {
    const [line] = seriesLines(
      { ok: true, series: seriesWrite(weekly(14)) },
      { ...context, dayTranslator: createTranslator('en', { timeZone: 'Europe/Berlin' }) },
    );
    expect(line?.text).toMatch(/^Makes 14 bookings: Jan 25, 2027, Feb 1, 2027, .*Apr 12, 2027, and 2 more$/);
    expect(line?.text).not.toMatch(/AM/);
  });

  it('names each skipped date with its reason', () => {
    const skipped = [
      {
        recurrence_id: '2027-02-01T08:00:00Z',
        start: '2027-02-01T08:00:00Z',
        end: '2027-02-01T10:00:00Z',
        problem: { status: 409, code: 'booking.conflict', detail: 'x', params: {} },
      },
    ];
    const lines = seriesLines({ ok: true, series: seriesWrite(weekly(2), { skipped }) }, context);
    expect(lines.map((line) => line.tone)).toEqual(['info', 'warning']);
    expect(lines[1]?.text).toBe(`Feb 1, 2027, 9:00 AM is skipped: ${translator.t('booking.conflict')}`);
  });

  it('after a refusal, names each refused date with its reason, the rule’s items too', () => {
    const occurrence = (start: string, problem: RejectedOccurrence['problem']) => ({
      recurrence_id: start,
      start,
      end: start,
      problem,
    });
    const lines = seriesLines(
      {
        ok: false,
        reload: false,
        problem: {
          status: 409,
          title: 'x',
          code: 'series.rejected',
          detail: 'x',
          params: { count: 2 },
          occurrences: [
            occurrence('2027-02-01T08:00:00Z', { status: 409, code: 'booking.conflict', detail: 'x', params: {} }),
            occurrence('2027-02-08T08:00:00Z', {
              status: 422,
              code: 'validation_failed',
              detail: 'x',
              params: {},
              errors: [{ code: 'booking.too_short', path: ['end'], params: { min: 'PT1H' } }],
            }),
          ],
        },
      },
      context,
    );
    expect(lines.map((line) => line.tone)).toEqual(['error', 'error', 'error']);
    expect(lines[0]?.text).toBe(translator.t('series.rejected', { count: 2 }));
    expect(lines[1]?.text).toBe(`Feb 1, 2027, 9:00 AM: ${translator.t('booking.conflict')}`);
    expect(lines[2]?.text).toBe(`Feb 8, 2027, 9:00 AM: ${translator.t('booking.too_short', { min: 'PT1H' }, ['end'])}`);
  });

  it('gives any other refusal as the booking form does, and each warning once', () => {
    const invalid = refused({ code: 'series.invalid_rule', status: 422, errors: [] });
    if (invalid.ok) throw new Error('a refusal');
    const lines = seriesLines(invalid, {
      ...context,
    });
    expect(lines).toHaveLength(1);
    const warned = seriesWrite(weekly(2));
    for (const booking of warned.bookings)
      booking.warnings = [{ code: 'rule.max_away', params: {}, overridden: false }];
    const ok = seriesLines({ ok: true, series: warned }, context);
    expect(ok.filter((line) => line.tone === 'warning')).toHaveLength(1);
  });
});
