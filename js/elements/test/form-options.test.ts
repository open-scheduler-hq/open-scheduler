/** The attributes of `<os-booking-form>` (M5 spec §4.1) and its `draft` property, read into the model's start. */
import { describe, expect, it } from 'vitest';
import { formInit, readFormOptions } from '../src/form/options';

const read = (attributes: Record<string, string>) => (name: string) => attributes[name] ?? null;

describe('readFormOptions', () => {
  it('needs api-base and workspace', () => {
    expect(readFormOptions(read({ workspace: 'w' }))).toEqual({ missing: ['api-base'] });
  });

  it('reads the attributes, with the views’ defaults', () => {
    const result = readFormOptions(
      read({
        'api-base': '/scheduler',
        workspace: ' w1 ',
        locale: 'de-AT',
        theme: 'dark',
        'time-zone': 'local',
        booking: 'b1',
        'booking-type': 't1',
        resources: 'r1, r2,,r1',
        start: '2027-01-18T09:00:00+01:00',
        end: 'tomorrow',
      }),
    );
    expect(result).toEqual({
      options: {
        apiBase: '/scheduler',
        workspaceId: 'w1',
        locale: 'de-AT', // the whole tag (M5 spec §15.1)
        theme: 'dark',
        credentials: 'same-origin',
        timeZone: 'local',
        init: {
          bookingId: 'b1',
          bookingTypeId: 't1',
          resources: [{ resourceId: 'r1' }, { resourceId: 'r2' }],
          start: new Date('2027-01-18T08:00:00Z'),
        },
      },
    });
  });
});

describe('formInit', () => {
  it('reads the series to edit (spec §7.3)', () => {
    const read2 = readFormOptions(read({ 'api-base': '/api', workspace: 'w', series: ' s-1 ' }));
    expect('options' in read2 && read2.options.init).toEqual({ seriesId: 's-1' });
  });

  it('lets the draft property win over the attributes', () => {
    const attributes = { bookingTypeId: 't1', resources: [{ resourceId: 'r1' }], start: new Date('2027-01-18T08:00Z') };
    expect(
      formInit(attributes, {
        booking_type_id: 't2',
        resources: ['r3', { resource_id: 'r4', amount: 50 }],
        end: '2027-01-18T10:00:00Z',
        fields: { note: 'x' },
        description: 'Plans',
        booked_for: null,
      }),
    ).toEqual({
      bookingTypeId: 't2',
      resources: [{ resourceId: 'r3' }, { resourceId: 'r4', amount: 50 }],
      start: new Date('2027-01-18T08:00Z'),
      end: new Date('2027-01-18T10:00:00Z'),
      fields: { note: 'x' },
      description: 'Plans',
      bookedFor: null,
    });
  });

  it('carries a repeat rule and tentative (M9 spec §4.5); a null rule is none', () => {
    expect(formInit({}, { rule: 'FREQ=WEEKLY;UNTIL=20270331;BYDAY=TU', tentative: true })).toEqual({
      rule: 'FREQ=WEEKLY;UNTIL=20270331;BYDAY=TU',
      tentative: true,
    });
    expect(formInit({}, { rule: null, tentative: false })).toEqual({ tentative: false });
  });

  it('leaves out what the draft property doesn’t give, and a time it can’t read', () => {
    expect(formInit({ bookingTypeId: 't1' }, { start: 'soon' })).toEqual({ bookingTypeId: 't1' });
    expect(formInit({ bookingTypeId: 't1' }, undefined)).toEqual({ bookingTypeId: 't1' });
  });
});
