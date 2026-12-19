// A kind's prototype booking type takes no bookings, so the form never offers it (M10 spec §3.6).
import type { BookingType } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { FormModel } from '../src/form/model';
import { ANA, B1, fakeController, formRead, json, LAB, LEAVE, storedBooking } from './form-fixtures';

const NOW = () => new Date('2027-01-18T07:12:00Z');

function typesWith(changes: Record<string, Partial<BookingType>>): BookingType[] {
  return formRead().booking_types.map((type) => ({ ...type, ...(changes[type.id] ?? {}) }));
}

async function newModel(types: BookingType[], bookingTypeId?: string) {
  const read = formRead({ booking_types: types });
  const { controller } = fakeController(() => json(read));
  const model = new FormModel({
    controller,
    timeline: read,
    init: { ...(bookingTypeId ? { bookingTypeId } : {}), resources: [{ resourceId: ANA }] },
    now: NOW,
  });
  await model.load();
  return model;
}

async function editModel(types: BookingType[], stored = storedBooking()) {
  const read = formRead({ booking_types: types, bookings: [stored], allowed: { [B1]: ['update'] } });
  const { controller } = fakeController((request) =>
    request.url.endsWith(`/v1/bookings/${B1}`) ? json(stored) : json(read),
  );
  const model = new FormModel({ controller, init: { bookingId: B1 }, now: NOW });
  await model.load();
  return model;
}

describe('a prototype booking type', () => {
  it('is never offered, even when asked for', async () => {
    const model = await newModel(typesWith({ [LAB]: { kind: 'course', prototype: true } }), LAB);
    expect(model.pickableTypes.map((type) => type.id)).toEqual([LEAVE]);
    expect(model.draft.bookingTypeId).toBe(LEAVE);
  });

  it('leaves a workspace whose only open type is one with nothing to book', async () => {
    const model = await newModel(
      typesWith({ [LAB]: { kind: 'course', prototype: true }, [LEAVE]: { archived: true } }),
    );
    expect(model.noOpenType).toBe(true);
    expect(model.emptyNote).toBe('ui.form.noOpenType');
  });

  it('leaves a stored booking of an ordinary type its own type', async () => {
    const model = await editModel(typesWith({ [LEAVE]: { kind: 'leave', prototype: true } }));
    expect(model.pickableTypes.map((type) => type.id)).toEqual([LAB]);
  });
});
