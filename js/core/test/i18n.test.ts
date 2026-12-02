import { describe, expect, it } from 'vitest';
import { createTranslator, LOCALES, messages } from '../src/i18n';
import { problem } from './fixtures';

/** Every error, item and warning code of spec §5.6, plus the client's own. */
const CODES = [
  // problems
  'unauthenticated',
  'forbidden',
  'not_found',
  'method_not_allowed',
  'booking.conflict',
  'resource.in_use',
  'resource_type.in_use',
  'booking_type.in_use',
  'node.in_use',
  'external_id.taken',
  'booking.stale',
  'unsupported_media_type',
  'validation_failed',
  // validation items
  'value.invalid',
  'reference.not_found',
  'booking.amount_exceeds_capacity',
  'time.missing_offset',
  'time.window_too_large',
  'field.unknown',
  'field.required',
  'field.invalid_type',
  'field.invalid_option',
  'booking.end_before_start',
  'booking.no_resources',
  'booking.duplicate_resource',
  'booking.resource_not_in_workspace',
  'booking.type_other_workspace',
  'node.cycle',
  'node.duplicate_resource',
  'node.parent_other_workspace',
  'node.invalid_kind',
  'time.unknown_zone',
  'calendar.duplicate_week',
  'calendar.hours_overlap',
  'calendar.exceptions_overlap',
  'calendar.unknown_region',
  'calendar.cycle',
  'calendar.too_deep',
  'calendar.in_use',
  'booking.misaligned',
  'booking.too_short',
  'booking.too_long',
  'booking.too_soon',
  'booking.too_far_ahead',
  'booking.outside_working_time',
  'booking.overlap',
  'booking.blocked',
  // warnings
  'booking.over_capacity',
  // the client's own
  'network.error',
  'http.error',
  'unknown',
];

/** Labels of `<os-timeline>`: the tree column, the editor's fields, busy blocks and the toasts. */
const UI = [
  'ui.name',
  'ui.type',
  'ui.description',
  'ui.amount',
  'ui.full_capacity',
  'ui.busy',
  'ui.busy_load',
  'ui.group_not_bookable',
  'ui.close',
  'ui.blocked',
  'ui.now',
];

const SAMPLE_PARAMS = {
  resource_id: 'r1',
  resource_name: 'Microscope',
  start: '2026-12-14T09:00:00Z',
  end: '2026-12-14T11:00:00Z',
  load: 2,
  capacity: 1,
  amount: 2,
  max_days: 400,
  options: ['red', 'green'],
  expected: 'number',
  status: 502,
  zone: 'Mars/Base',
  part: 'country',
  value: 'XX',
  max: 5,
  used_by: 'resource',
  granularity: 'minute',
  minute_step: 30,
  time_zone: 'Europe/Berlin',
  min: 'PT30M',
  scope: 'entire',
  name: 'Year-end closing',
  blocked_period_id: 'bp1',
  booking_ids: ['b1'],
};

describe('labels', () => {
  it('differ between the languages', () => {
    const en = createTranslator('en');
    const de = createTranslator('de');
    expect([en.t('ui.type'), de.t('ui.type')]).toEqual(['Type', 'Art']);
    expect(de.t('ui.busy_load', { load: 1.5 })).toContain('1,5');
  });
});

describe('messages', () => {
  it.each(LOCALES)('%s has a message for every code and label, and nothing else', (locale) => {
    expect(Object.keys(messages[locale]).sort()).toEqual([...CODES, ...UI].sort());
  });

  it.each(LOCALES)('%s formats every message with its params', (locale) => {
    const { t } = createTranslator(locale);
    for (const code of [...CODES, ...UI]) {
      const text = t(code, SAMPLE_PARAMS, ['fields', 'serial']);
      expect(text, code).not.toMatch(/[{}]/);
      expect(text.length, code).toBeGreaterThan(code.startsWith('ui.') ? 1 : 5);
    }
  });

  it.each(LOCALES)('%s says what still uses a calendar and which part of a holiday region is unknown', (locale) => {
    const { t } = createTranslator(locale);
    const users = ['resource', 'resource_type', 'calendar'].map((used_by) => t('calendar.in_use', { used_by }));
    const parts = ['country', 'subdivision', 'category'].map((part) =>
      t('calendar.unknown_region', { part, value: 'XX' }),
    );
    expect(new Set(users).size).toBe(3);
    expect(new Set(parts).size).toBe(3);
    for (const text of [...users, ...parts]) expect(text).not.toMatch(/[{}]/);
  });

  it('reads rule durations as words in each language', () => {
    const en = createTranslator('en');
    const de = createTranslator('de');
    expect(en.t('booking.too_long', { max: 'PT8H' })).toBe('This booking is too long: it may last at most 8 hours.');
    expect(de.t('booking.too_long', { max: 'PT8H' })).toBe(
      'Diese Buchung ist zu lang: Sie darf höchstens 8 Stunden dauern.',
    );
    expect(en.t('booking.too_short', { min: 'PT30M' })).toBe(
      'This booking is too short: it must last at least 30 minutes.',
    );
    expect(en.t('booking.too_soon', { min: 'P1DT12H' })).toBe(
      'This booking starts too soon: book at least 1 day, 12 hours ahead.',
    );
    expect(de.t('booking.too_far_ahead', { max: 'P6M' })).toBe(
      'Diese Buchung liegt zu weit in der Zukunft: Buchen Sie höchstens 6 Monate im Voraus.',
    );
    expect(en.t('booking.too_long', { max: 'a while' })).toBe('This booking is too long: it may last at most a while.');
  });

  it.each(LOCALES)('%s explains each grid and each working-time scope', (locale) => {
    const { t } = createTranslator(locale);
    const grids = ['minute', 'half_day', 'day'].map((granularity) =>
      t('booking.misaligned', { granularity, minute_step: 15, time_zone: 'Europe/Berlin' }),
    );
    const scopes = ['entire', 'endpoints'].map((scope) =>
      t('booking.outside_working_time', { ...SAMPLE_PARAMS, scope }),
    );
    expect(new Set(grids).size).toBe(3);
    expect(new Set(scopes).size).toBe(2);
    expect(grids[0]).toContain('15');
    for (const text of [...grids, ...scopes]) expect(text).not.toMatch(/[{}]/);
  });
});

describe('formatProblem', () => {
  it('fills in the conflict params, with times in the browser time zone', () => {
    const en = createTranslator('en');
    const conflict = problem(409, 'booking.conflict', { params: SAMPLE_PARAMS });
    const text = en.formatProblem(conflict);
    expect(text).toContain('Microscope');
    expect(text).toMatch(/9:00/);
    expect(text).toMatch(/11:00/);
    expect(createTranslator('de').formatProblem(conflict)).toMatch(/Microscope.*09:00/);
  });

  it('shows times in the zone it’s given, e.g. a timeline’s display zone', () => {
    const conflict = problem(409, 'booking.conflict', { params: SAMPLE_PARAMS });
    const kolkata = createTranslator('de', { timeZone: 'Asia/Kolkata' });
    expect(kolkata.timeZone).toBe('Asia/Kolkata');
    expect(kolkata.formatProblem(conflict)).toMatch(/14:30.*16:30/);
    expect(createTranslator('de').timeZone).toBeUndefined();
  });

  it('lists each item of a validation problem', () => {
    const en = createTranslator('en');
    const invalid = problem(422, 'validation_failed', {
      errors: [
        { code: 'booking.end_before_start', path: ['end'], params: {} },
        { code: 'field.required', path: ['fields', 'serial'], params: {} },
      ],
    });
    expect(en.formatProblem(invalid).split('\n')).toEqual([
      en.t('booking.end_before_start'),
      en.t('field.required', {}, ['fields', 'serial']),
    ]);
    expect(en.t('field.required', {}, ['fields', 'serial'])).toContain('serial');
  });

  it("falls back to the server's detail for codes it doesn't know, e.g. from a plugin", () => {
    const en = createTranslator('en');
    expect(en.formatProblem(problem(409, 'lab.training_required'))).toBe('lab.training_required (detail)');
    expect(en.t('lab.training_required')).toBe(en.t('unknown'));
  });

  it('survives params that are missing', () => {
    const de = createTranslator('de');
    expect(() => de.t('booking.conflict', {})).not.toThrow();
    expect(de.t('booking.conflict', {})).not.toMatch(/[{}]/);
  });
});
