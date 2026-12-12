/**
 * The form with staffing's types (M8 spec §7.1, §7.3; part F plan decisions 11, 11a): the "Tentative" switch, the type
 * picker without archived types, and a new booking that never starts on one.
 */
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

describe('the "Tentative" switch', () => {
  it('shows for a type that takes tentative bookings, and is sent', async () => {
    const model = await newModel(typesWith({ [LAB]: { tentative: true } }));
    expect(model.showTentative).toBe(true);
    model.setTentative(true);
    expect(model.draft.tentative).toBe(true);
    model.setType(LEAVE);
    expect([model.draft.tentative, model.showTentative]).toEqual([false, false]);
  });

  it('stays for a stored tentative booking whose type no longer takes them, so it can be cleared', async () => {
    const model = await editModel(formRead().booking_types, storedBooking({ tentative: true }));
    expect(model.showTentative).toBe(true);
    model.setTentative(false);
    expect(model.showTentative).toBe(false);
  });
});

describe('archived types', () => {
  it('leave the picker, and a new booking takes the first open type even when asked for an archived one', async () => {
    const model = await newModel(typesWith({ [LAB]: { archived: true } }), LAB);
    expect(model.pickableTypes.map((type) => type.id)).toEqual([LEAVE]);
    expect(model.draft.bookingTypeId).toBe(LEAVE);
    expect(model.noOpenType).toBe(false);
  });

  it('keep a stored booking’s own type in the picker', async () => {
    const model = await editModel(typesWith({ [LAB]: { archived: true } }));
    expect(model.pickableTypes.map((type) => type.id)).toEqual([LAB, LEAVE]);
  });

  it('leave a new booking nothing to take when every type is archived', async () => {
    const model = await newModel(typesWith({ [LAB]: { archived: true }, [LEAVE]: { archived: true } }));
    expect(model.noOpenType).toBe(true);
    expect(model.pickableTypes).toEqual([]);
    expect(model.emptyNote).toBe('ui.form.noOpenType');
  });

  it('say a workspace without any type has none yet, not that they are archived', async () => {
    const model = await newModel([]);
    expect(model.noOpenType).toBe(true);
    expect(model.emptyNote).toBe('ui.form.no_types');
    expect((await newModel(formRead().booking_types)).emptyNote).toBeUndefined();
  });
});
