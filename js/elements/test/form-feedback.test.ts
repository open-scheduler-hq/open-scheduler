/**
 * What a check's answer shows (M5 spec §4.5): refusals under their fields or above the buttons, the conflicts, the
 * warnings, what the booking uses of each quota; and when "Save anyway" and "Send request" show.
 */
import { createTranslator, type EditResult, type Problem, type Quota } from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allOverridable, feedbackLines } from '../src/form/feedback';
import { FormModel } from '../src/form/model';
import { ANA, B1, BEN, fakeController, formRead, json, LAB, LEAVE, SCOPE, storedBooking } from './form-fixtures';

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
    expect(lines.map((line) => line.text)).toEqual([
      'Microscope is already booked from Jan 18, 2027 9:00 AM to Jan 18, 2027 10:00 AM.',
      'Microscope: Jan 18, 2027 9:00 AM – Jan 18, 2027 10:00 AM, Calibration',
      'Ana: Jan 18, 2027 9:00 AM – Jan 18, 2027 10:00 AM',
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

  it('shows nothing before a check answers', () => {
    expect(feedbackLines(undefined, context)).toEqual([]);
  });
});

describe('allOverridable', () => {
  it('is true only for a refusal every item of which an override lifts', () => {
    const item = (overridable: boolean) => ({ code: 'booking.too_short', path: ['end'], params: {}, overridable });
    const problem = (errors: ReturnType<typeof item>[]) =>
      ({ status: 422, title: 'x', code: 'validation_failed', detail: 'x', params: {}, errors }) as Problem;
    expect(allOverridable(problem([item(true), item(true)]))).toBe(true);
    expect(allOverridable(problem([item(true), item(false)]))).toBe(false);
    expect(allOverridable(problem([]))).toBe(false);
    expect(allOverridable({ ...problem([]), status: 409, code: 'booking.conflict', errors: undefined })).toBe(false);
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
