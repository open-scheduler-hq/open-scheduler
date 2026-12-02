import { describe, expect, it } from 'vitest';
import { createInput, followTypeDefault, updatePatch } from '../src/edits';

const START = new Date('2026-12-14T09:00:00Z');
const END = new Date('2026-12-14T11:00:00Z');

describe('createInput', () => {
  it('books the row it was created on, with the editor values', () => {
    const values = { bookingTypeId: 't1', startDate: START, endDate: END, description: ' Calibration ', amount: 2 };
    expect(createInput(values, 'r1')).toEqual({
      booking_type_id: 't1',
      start: '2026-12-14T09:00:00.000Z',
      end: '2026-12-14T11:00:00.000Z',
      resources: [{ resource_id: 'r1', amount: 2 }],
      description: ' Calibration ',
    });
  });

  it('books the full capacity for an empty amount, as an edit does, and leaves out an empty description', () => {
    // The editor shows the type's default amount when a booking is drawn, so an empty field was emptied on purpose.
    const values = { bookingTypeId: 't1', startDate: START, endDate: END, description: '  ', amount: null };
    expect(createInput(values, 'r1')).toEqual({
      booking_type_id: 't1',
      start: '2026-12-14T09:00:00.000Z',
      end: '2026-12-14T11:00:00.000Z',
      resources: [{ resource_id: 'r1', amount: null }],
    });
    expect(createInput({ ...values, amount: Number.NaN }, 'r1').resources).toEqual([
      { resource_id: 'r1', amount: null },
    ]);
  });
});

describe('followTypeDefault', () => {
  it("takes the new type's default while the amount is still the old type's", () => {
    expect(followTypeDefault(1, 1, null)).toBeNull();
    expect(followTypeDefault(null, null, 50)).toBe(50);
    expect(followTypeDefault(Number.NaN, null, 50)).toBe(50);
  });

  it('keeps an amount the user chose', () => {
    expect(followTypeDefault(3, 1, null)).toBe(3);
    expect(followTypeDefault(null, 1, 50)).toBeNull(); // emptied: full capacity
  });
});

describe('updatePatch', () => {
  const original = {
    bookingTypeId: 't1',
    startDate: START,
    endDate: END,
    description: 'Calibration',
    resources: [{ resource_id: 'r1', amount: 50 }],
  };

  it('sends only what changed', () => {
    expect(updatePatch({ ...original, amount: 50 }, original)).toEqual({});
    const later = new Date('2026-12-14T12:00:00Z');
    expect(updatePatch({ bookingTypeId: 't2', startDate: START, endDate: later, description: '' }, original)).toEqual({
      booking_type_id: 't2',
      end: '2026-12-14T12:00:00.000Z',
      description: null,
    });
  });

  it('changes the amount of a booking with one resource', () => {
    expect(updatePatch({ ...original, amount: 25 }, original)).toEqual({
      resources: [{ resource_id: 'r1', amount: 25 }],
    });
    expect(updatePatch({ ...original, amount: null }, original)).toEqual({
      resources: [{ resource_id: 'r1', amount: null }],
    });
  });

  it('never touches the resources of a booking with several', () => {
    const several = {
      ...original,
      resources: [
        { resource_id: 'r1', amount: 50 },
        { resource_id: 'r2', amount: null },
      ],
    };
    expect(updatePatch({ ...several, amount: 10 }, several)).toEqual({});
  });

  it('treats a cleared number field like no amount', () => {
    const full = { ...original, resources: [{ resource_id: 'r1', amount: null }] };
    expect(updatePatch({ ...full, amount: Number.NaN }, full)).toEqual({});
  });
});
