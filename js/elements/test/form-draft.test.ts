/**
 * A new booking from a draft with a repeat rule and tentative (M9 spec §4.5): the form opens with its Repeat section
 * set to the rule, in the workspace's zone, and tentative where the type takes it; an allocation without an amount
 * takes the type's default.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FormModel } from '../src/form/model';
import { formInit } from '../src/form/options';
import { fakeController, formRead, json, LAB, LEAVE, SCOPE } from './form-fixtures';

const NOW = () => new Date('2027-01-18T07:12:00Z');
// Tuesday 2027-02-02, 09:00–11:00 in Berlin.
const START = new Date('2027-02-02T08:00:00Z');
const END = new Date('2027-02-02T10:00:00Z');
const RULE = 'FREQ=WEEKLY;UNTIL=20270331;BYDAY=TU';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function opened(init: Parameters<typeof formInit>[1], tentativeType = true) {
  const read = formRead();
  const types = read.booking_types.map((type) => (type.id === LAB ? { ...type, tentative: tentativeType } : type));
  const { controller } = fakeController(async (request) =>
    request.url.includes('/timeline') ? json({ ...read, booking_types: types }) : json({}, 200),
  );
  return new FormModel({
    controller,
    timeline: { ...read, booking_types: types },
    init: formInit({}, init),
    now: NOW,
  });
}

describe('a draft with a rule and tentative', () => {
  it('opens with the Repeat section set to the rule and tentative ticked', async () => {
    const model = opened({
      booking_type_id: LAB,
      resources: [SCOPE],
      start: START,
      end: END,
      rule: RULE,
      tentative: true,
    });
    await model.load();
    expect(model.showRepeat).toBe(true);
    expect(model.repeat).toEqual({ kind: 'weekly', interval: 1, days: ['TU'], end: { until: '2027-03-31' } });
    expect(model.draft.tentative).toBe(true);
    expect(model.draft.start).toEqual(START);
  });

  it('isn’t tentative for a type that doesn’t take it', async () => {
    const model = opened({ booking_type_id: LAB, resources: [SCOPE], start: START, end: END, tentative: true }, false);
    await model.load();
    expect(model.draft.tentative).toBe(false);
    expect(model.repeat).toEqual({ kind: 'none' });
  });

  it('opens a rule the Repeat section can’t show as the rule itself', async () => {
    const rule = 'FREQ=MONTHLY;COUNT=3;BYDAY=-1FR';
    const model = opened({ booking_type_id: LAB, resources: [SCOPE], start: START, end: END, rule });
    await model.load();
    expect(model.repeat).toEqual({ kind: 'rule', text: rule });
  });

  it('gives an allocation without an amount the type’s default', async () => {
    const model = opened({ booking_type_id: LEAVE, resources: [{ resource_id: SCOPE }], start: START, end: END });
    await model.load();
    expect(model.draft.resources).toEqual([{ resourceId: SCOPE, amount: 100 }]);
  });
});

describe('the propose route’s own answer (M9 part C, Review Focus 5)', () => {
  const fixture = JSON.parse(
    readFileSync(new URL('../../../python/open-scheduler-ai/tests/booking/answer.json', import.meta.url), 'utf8'),
  ) as { draft: Record<string, unknown> & { resources: { resource_id: string }[] } };

  it('is read by formInit as it is: times with an offset, allocations without an amount', () => {
    const [allocation] = fixture.draft.resources;
    expect(formInit({}, fixture.draft as Parameters<typeof formInit>[1])).toEqual({
      bookingTypeId: fixture.draft.booking_type_id,
      resources: [{ resourceId: allocation?.resource_id }],
      start: new Date('2026-12-22T23:00:00Z'),
      end: new Date('2027-01-02T23:00:00Z'),
      fields: {},
      description: null,
      tentative: false,
    });
  });

  it('opens in the form with the type’s default amount and its times', async () => {
    const draft = { ...fixture.draft, booking_type_id: LEAVE, resources: [{ resource_id: SCOPE }] };
    const model = opened(draft as Parameters<typeof formInit>[1]);
    await model.load();
    expect(model.draft.resources).toEqual([{ resourceId: SCOPE, amount: 100 }]);
    expect([model.draft.start, model.draft.end]).toEqual([
      new Date('2026-12-22T23:00:00Z'),
      new Date('2027-01-02T23:00:00Z'),
    ]);
    expect(model.repeat).toEqual({ kind: 'none' });
  });
});
