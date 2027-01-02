import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTranslator, type DaysOf, LOCALES, messages } from '../src/i18n';
import { problem } from './fixtures';

/** Every error, item and warning code of spec §5.6, plus the client's own. */
const CODES = [
  // problems
  'unauthenticated',
  'forbidden',
  'not_found',
  'method_not_allowed',
  'service_unavailable',
  'too_many_requests',
  'unprocessable',
  'internal_error',
  'identity.keys_unavailable',
  'database.busy',
  'database.conflict',
  'user.not_found',
  'booking.conflict',
  'resource.in_use',
  'resource_type.in_use',
  'booking_type.in_use',
  'node.in_use',
  'field.in_use',
  'external_id.taken',
  'external_id.unavailable',
  'product.active',
  'value.required',
  'value.unknown',
  'workspace.product',
  'role.product',
  'role.scope',
  'plugin.only',
  'resource.user_id_taken',
  'role.in_use',
  'role.name_taken',
  'role_assignment.exists',
  'role_assignment.last_admin',
  'booking.stale',
  'unsupported_media_type',
  'request.too_large',
  'validation_failed',
  'series.rejected',
  'series.stale',
  'events.expired',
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
  'field.private',
  'field.unknown_type',
  'field.type_unavailable',
  'field.type_not_allowed',
  'field.shape_change',
  'principals.unsupported',
  'field.file_not_found',
  'field.image_required',
  'field.not_unique',
  'field.resource_type',
  'files.not_an_image',
  'files.dimensions',
  'files.too_large',
  'files.too_many',
  'files.content_type',
  'files.unsupported',
  'files.not_found',
  'files.store_failed',
  'unsupported',
  'webhook.url_invalid',
  'webhook.too_many',
  'webhook.unresolved',
  'webhook.not_public',
  'webhook.redirect',
  'webhook.timeout',
  'webhook.no_answer',
  'webhook.certificate',
  'webhook.tls',
  'webhook.refused',
  'webhook.not_http',
  'webhook.connection',
  'booking.end_before_start',
  'booking.no_resources',
  'booking.duplicate_resource',
  'booking.resource_not_in_workspace',
  'booking.resource_type',
  'booking.type_other_workspace',
  'booking.tentative_off',
  'booking_type.archived',
  'booking_type.prototype',
  'node.cycle',
  'node.duplicate_resource',
  'node.parent_other_workspace',
  'node.invalid_kind',
  'node.too_deep',
  'time.unknown_zone',
  'calendar.duplicate_week',
  'calendar.hours_overlap',
  'calendar.exceptions_overlap',
  'calendar.unknown_region',
  'holidays.unknown_country',
  'calendar.cycle',
  'calendar.too_deep',
  'calendar.in_use',
  'booking.misaligned',
  'booking.too_short',
  'booking.too_long',
  'booking.too_large',
  'booking.too_soon',
  'booking.too_far_ahead',
  'booking.outside_working_time',
  'booking.overlap',
  'booking.concurrent_limit',
  'booking.not_allowed_user',
  'booking.refused',
  'booking.blocked',
  'rule.unknown_kind',
  'rule.unavailable',
  'rule.read_limit',
  'booking.inactive',
  'booking.invalid_transition',
  'booking.stale_stage', // another approver moved the request on first
  'booking.gone', // the client's own: it left the view while the user was asked about it
  'booking.checked_out', // M8 part D: handover (M8 spec §5.1)
  'handover.off',
  'handover.state',
  'handover.too_early',
  'substitute.self', // approval substitutes (M8 spec §3.3)
  'substitute.too_long',
  'substitute.no_view',
  'quota.exceeded',
  'quota.groups_unavailable', // quotas per group (M8 spec §14.9)
  'quota.groups_unsupported',
  // M8 part C (quotas over time)
  'schedule.not_found',
  'quota.no_carry_over',
  'grant.carried_over',
  'bridge.window',
  'series.invalid_rule',
  'series.too_long',
  'series.too_long_together',
  'series.too_large',
  'series.empty',
  'series.all_started',
  'series.start_in_past',
  // warnings
  'booking.over_capacity',
  'template.time_skipped', // a template's item left out: the clocks skip its time
  'template.image_dropped', // a template's picture left off: no such file here
  'template.shared_kept', // a shared calendar used as it is, though the template asks for another zone or holidays
  'template.sample_for_other', // a template's sample left out: its person is someone else's account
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
  'ui.private',
  'ui.visitor', // somebody without an account (M10 spec §6.5)
  'ui.other_workspace',
  'ui.nav.today',
  'ui.nav.back',
  'ui.nav.forward',
  'ui.nav.view',
  'ui.view.day',
  'ui.view.week',
  'ui.view.month',
  'ui.view.year',
  'ui.filter.button',
  'ui.filter.title',
  'ui.filter.search',
  'ui.filter.none',
  'ui.filter.types',
  'ui.filter.mine',
  'ui.filter.hideTentative',
  'ui.filter.archived',
  'ui.filter.other',
  'ui.filter.clear',
  'ui.group.by',
  'ui.group.tree',
  'ui.group.none',
  'ui.group.expand_all',
  'ui.group.collapse_all',
  'ui.nav.week_title',
  'ui.nav.week_header',
  'ui.group.no_value',
  'ui.group_not_bookable',
  'ui.close',
  'ui.blocked',
  'ui.now',
  'ui.offline',
  'ui.offline_detail',
  'ui.approve',
  'ui.decline',
  'ui.cancel_booking',
  'ui.pending',
  'ui.tentative',
  'ui.waiting_for', // the stage a request waits at (M8 spec §3.5)
  'ui.history.on_behalf_of',
  'ui.occurrence',
  'ui.comment',
  'ui.back',
  'ui.edit',
  'ui.delete',
  'ui.list.inbox_title',
  'ui.list.status',
  'ui.list.resources',
  'ui.list.start',
  'ui.list.end',
  'ui.list.for',
  'ui.list.created_by',
  'ui.timeline.empty',
  'ui.timeline.no_match',
  'ui.timeline.clear_filter',
  'ui.list.empty',
  'ui.list.inbox_empty',
  'ui.list.inbox_more',
  'ui.list.overdue_title',
  'ui.list.overdue_empty',
  'ui.list.overdue_more',
  'ui.status.requested',
  'ui.status.confirmed',
  'ui.view.agenda',
  'ui.resources.button',
  'ui.resources.title',
  'ui.resources.all',
  'ui.resources.none_found',
  'ui.approve_title',
  'ui.decline_title',
  'ui.cancel_title',
  'ui.delete_when',
  'ui.move_booking',
  'ui.move_title',
  'ui.move_before',
  'ui.move_after',
  'ui.told',
  'ui.told_many',
  'ui.told_visitor',
  'ui.bookings_count',
  'ui.toolbar',
  'ui.toolbar.more',
  'ui.cancel',
  'ui.csv.export',
  'ui.ics.subscribe',
  'ui.ics.title',
  'ui.ics.intro',
  'ui.ics.mine',
  'ui.ics.entered',
  'ui.ics.details',
  'ui.ics.create',
  'ui.ics.default_name',
  'ui.ics.created_title',
  'ui.ics.shown_once',
  'ui.ics.address',
  'ui.ics.copy',
  'ui.ics.copied',
  'ui.ics.copy_failed',
  'ui.ics.open',
  'ui.ics.feeds_title',
  'ui.ics.feeds_none',
  'ui.ics.feeds_entered',
  'ui.ics.feeds_all',
  'ui.ics.feeds_every_workspace',
  'ui.ics.feeds_only',
  'ui.ics.feeds_only_more',
  'ui.ics.feeds_certain',
  'ui.ics.feeds_details',
  'ui.ics.feeds_busy',
  'ui.ics.feeds_fetched',
  'ui.ics.feeds_never',
  'ui.ics.rotate',
  'ui.ics.rotate_ask',
  'ui.ics.rotate_confirm',
  'ui.ics.delete',
  'ui.ics.delete_ask',
  'ui.ics.delete_confirm',
  'ui.ics.deleted',
  'ui.form.new_title',
  'ui.form.edit_title',
  'ui.form.loading',
  'ui.form.resources',
  'ui.form.search',
  'ui.form.when',
  'ui.when.am',
  'ui.when.pm',
  'ui.when.from_midday',
  'ui.when.to_midday',
  'ui.when.midday_on',
  'ui.when.midday_to_midday',
  'ui.agenda.all_day',
  'ui.agenda.from',
  'ui.agenda.until',
  'ui.form.first_day',
  'ui.form.last_day',
  'ui.form.start',
  'ui.form.end',
  'ui.form.start_time',
  'ui.form.end_time',
  'ui.form.start_half',
  'ui.form.end_half',
  'ui.form.morning',
  'ui.form.afternoon',
  'ui.form.zone_note',
  'ui.form.for',
  'ui.form.me',
  'ui.form.nobody',
  'ui.form.confirm_now',
  'ui.form.tentative',
  'ui.form.archived_type',
  'ui.form.noOpenType',
  'ui.form.required',
  'ui.form.yes',
  'ui.form.no',
  'ui.form.editor_missing',
  'ui.form.editor_failed',
  'ui.form.field_unavailable',
  'ui.form.principals_unavailable',
  'ui.form.image_choose',
  'ui.form.image_remove',
  'ui.form.principals_search',
  'ui.form.principals_results',
  'ui.form.principals_failed',
  'ui.form.refused_reject',
  'ui.form.refused_warn',
  'ui.form.save',
  'ui.form.request',
  'ui.form.save_anyway',
  'ui.form.delete',
  'ui.form.delete_title',
  'ui.form.uses',
  'ui.form.conflict_item',
  'ui.form.back_to_approval',
  'ui.form.unsaved_dropped',
  'ui.form.discard_title',
  'ui.form.discard',
  'ui.form.keep',
  'ui.form.changed_elsewhere',
  'ui.form.read_only',
  'ui.form.series_read_only',
  'ui.form.no_types',
  'ui.form.series_date',
  'ui.form.series_day',
  'ui.form.series_dates',
  'ui.form.series_changes',
  'ui.form.series_more',
  'ui.form.series_skipped',
  'ui.form.series_rejected',
  'ui.form.repeat',
  'ui.form.repeat_none',
  'ui.form.repeat_daily',
  'ui.form.repeat_weekly',
  'ui.form.repeat_monthly',
  'ui.form.repeat_rule',
  'ui.form.repeat_every',
  'ui.form.repeat_days_unit',
  'ui.form.repeat_weeks_unit',
  'ui.form.repeat_on',
  'ui.form.repeat_month_day',
  'ui.form.repeat_ends',
  'ui.form.repeat_after',
  'ui.form.repeat_times',
  'ui.form.repeat_on_date',
  'ui.form.repeat_count_label',
  'ui.form.repeat_until_label',
  'ui.form.repeat_rule_text',
  'ui.form.repeat_collide',
  'ui.form.repeat_fail',
  'ui.form.repeat_skip',
  'ui.form.repeat_interval',
  'ui.form.repeat_days',
  'ui.form.repeat_day',
  'ui.form.repeat_count',
  'ui.form.repeat_until',
  'ui.form.repeat_rule_empty',
  'ui.form.schedule_note',
  'ui.form.series_begun',
  'ui.form.series_title',
  'ui.form.occurrence_note',
  'ui.form.edit_series',
  'ui.form.cancel_series',
  'ui.form.delete_series',
  'ui.form.delete_series_title',
  'ui.form.approve_series_title',
  'ui.form.decline_series_title',
  'ui.form.cancel_series_title',
  'ui.utilization.button',
  'ui.utilization.cell',
  'ui.utilization.away',
  'ui.utilization.group',
  'ui.utilization.tentative',
  'ui.utilization.week',
  'ui.utilization.left',
  'ui.utilization.left_cell',
  'ui.utilization.alt',
  'ui.check_out',
  'ui.return',
  'ui.return_release',
  'ui.check_out_title',
  'ui.return_title',
  'ui.handover.checked_out',
  'ui.handover.returned',
  'ui.handover.overdue',
  'ui.handover.column',
  'ui.overdue_since',
  'ui.overdue_filter',
  'ui.balances.title',
  'ui.balances.amount',
  'ui.balances.left',
  'ui.balances.period',
  'ui.balances.allowance',
  'ui.balances.allowance_of_full',
  'ui.balances.granted',
  'ui.balances.deducted',
  'ui.balances.used',
  'ui.balances.requested',
  'ui.balances.expires',
  'ui.balances.show_all',
  'ui.balances.show_fewer',
  'ui.balances.bridges',
  'ui.balances.bridge',
  'ui.balances.bridge_take',
  'ui.balances.bridge_span',
  'ui.balances.failed',
];

/** What `<os-gantt>` says (M12 spec §5.3). */
const GANTT = [
  'gantt.label',
  'gantt.column.number',
  'gantt.column.name',
  'gantt.column.start',
  'gantt.column.end',
  'gantt.column.duration',
  'gantt.column.progress',
  'gantt.column.deadline',
  'gantt.days',
  'gantt.done',
  'gantt.deadline',
  'gantt.critical',
  'gantt.late',
  'gantt.length.day',
  'gantt.length.time',
  'gantt.broken',
  'gantt.parked',
  'gantt.periods',
  'gantt.period',
  'gantt.no_dates',
  'gantt.today',
  'gantt.now',
  'gantt.add',
  'gantt.no_answer',
  'gantt.refused',
  'gantt.lost',
  'gantt.lost.fixed',
  'gantt.lost.value',
  'gantt.said.placed',
  'gantt.said.edited',
  'gantt.said.added',
  'gantt.said.linked',
  'gantt.said.moved',
  'gantt.said.deleted',
  'gantt.said.stays',
  'gantt.said.fixed',
  'gantt.said.order',
  'gantt.own.add',
  'gantt.own.said.added',
  'gantt.own.said.deleted',
];

const SAMPLE_PARAMS = {
  key: 'skills',
  task: 'step',
  tasks: 'steps',
  seconds: 15,
  hasLeft: 'yes',
  hasTentative: 'yes',
  tentative: '25%',
  over: 'yes',
  type: 'kinds.code',
  when: 'Dec 7, 2026, 10:00 AM',
  days: 'Dec 7 – 9, 2026',
  label: 'Department',
  week: 2,
  month: 'Jan 2027',
  year: '2027',
  resource_id: 'r1',
  resource_name: 'Microscope',
  start: '2026-12-14T09:00:00Z',
  end: '2026-12-14T11:00:00Z',
  load: 2,
  capacity: 1,
  amount: 2,
  max_days: 400,
  width: 9000,
  height: 10,
  max_side: 8192,
  max_pixels: 40000000,
  limit: 1048576,
  options: ['red', 'green'],
  expected: 'number',
  status: 502,
  zone: 'Mars/Base',
  part: 'country',
  country: 'XX',
  value: 'XX',
  max: 5,
  stage: 'Team lead',
  index: 1,
  at: '2026-12-14T09:00:00Z',
  used_by: 'resource',
  granularity: 'minute',
  minute_step: 30,
  time_zone: 'Europe/Berlin',
  min: 'PT30M',
  scope: 'entire',
  name: 'Year-end closing',
  names: 'Babbage, Curie',
  blocked_period_id: 'bp1',
  booking_ids: ['b1'],
  from: 'requested',
  to: 'confirmed',
  quota_id: 'q1',
  subject: 'r1',
  unit: 'days',
  period_start: '2027-01-01',
  period_end: '2027-12-31',
  available: 25,
  used: 26,
  count: 3,
  reason: 'unknown_part',
  max_occurrences: 500,
  max_years: 3,
  remaining: 22,
  hasPeriod: 'yes',
  dates: ['May 4, 2027', 'May 11, 2027'],
  date: 'May 4, 2027',
  period: 'week 2',
  left: 3,
  booked: '4.8',
  percent: '60%',
  text: 'Alice, Mon: 75% booked',
  full: '25 days',
  take: 1,
  off: 4,
  holidays: 'Ascension Day',
  people: ['Alice'],
  place: ['Room 1'],
  hasPlace: 'yes',
  span: '1–5 Mar 2027',
  column: 'Start',
  inside: 'yes',
  group: 'Build',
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
    expect(Object.keys(messages[locale]).sort()).toEqual([...CODES, ...UI, ...GANTT].sort());
  });

  it.each(LOCALES)('%s formats every message with its params', (locale) => {
    const { t } = createTranslator(locale);
    for (const code of [...CODES, ...UI, ...GANTT]) {
      const text = t(code, SAMPLE_PARAMS, ['fields', 'serial']);
      expect(text, code).not.toMatch(/[{}]/);
      if (code !== 'unknown') expect(text, code).not.toBe(t('unknown')); // no param it needs is missing
      expect(text.length, code).toBeGreaterThan(/^(ui|gantt)\./.test(code) ? 1 : 5);
    }
  });

  it('words a substitute who can’t see the workspace for whoever creates the row, and German says Buchungsart', () => {
    // An admin may create the row for someone else: "for you" would be wrong.
    expect(messages.en['substitute.no_view']).not.toMatch(/\byou\b/i);
    expect(messages.de['substitute.no_view']).not.toMatch(/\bSie\b/);
    for (const text of Object.values(messages.de)) {
      expect(text).not.toMatch(/Anträge|Buchungen dieses Typs|Buchungstyps/);
    }
  });

  it.each(LOCALES)('%s gives a picture’s size limit in megabytes, not bytes', (locale) => {
    const text = createTranslator(locale).t('files.too_large', { limit: 5_242_880 });
    expect(text).toContain('5 MB');
    expect(text).not.toMatch(/5[.,]?242/);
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
    expect(de.t('booking.too_large', { max: 'P10Y' })).toBe(
      'Diese Buchung umfasst zu viel: Ihre Dauer mal die Zahl ihrer Ressourcen darf höchstens 10 Jahre ergeben. ' +
        'Buchen Sie weniger Ressourcen oder eine kürzere Zeit.',
    );
  });

  it.each(LOCALES)('%s explains each grid and each working-time scope', (locale) => {
    const { t } = createTranslator(locale);
    const grids = ['minute', 'half_day', 'day'].map((granularity) =>
      t('booking.misaligned', { granularity, minute_step: 15, time_zone: 'Europe/Berlin' }),
    );
    const scopes = ['entire', 'endpoints', 'some'].map((scope) =>
      t('booking.outside_working_time', { ...SAMPLE_PARAMS, scope }),
    );
    expect(new Set(grids).size).toBe(3);
    expect(new Set(scopes).size).toBe(3);
    expect(grids[0]).toContain('15');
    for (const text of [...grids, ...scopes]) expect(text).not.toMatch(/[{}]/);
  });

  it('names a limit’s scope only when it has one (M8 spec §2.4)', () => {
    const { t } = createTranslator('en', { timeZone: 'UTC' });
    const at = '2026-12-14T00:00:00Z';
    expect(t('booking.concurrent_limit', { max: 2, at, scope: 'Team A' })).toBe(
      'At most 2 at once in Team A: that’s exceeded from Dec 14, 2026.',
    );
    expect(t('booking.concurrent_limit', { max: 2, at, scope: null })).toBe(
      'At most 2 at once: that’s exceeded from Dec 14, 2026.',
    );
  });

  it('says from when as what is booked says its days, else with the time', () => {
    const from = (at: string, locale: string, days?: DaysOf) => {
      const { t } = createTranslator(locale, { timeZone: 'America/New_York', ...(days ? { days } : {}) });
      return t('booking.concurrent_limit', { max: 2, at, scope: null }).replace(/\s/g, ' ');
    };
    const berlin = { zone: 'Europe/Berlin' };
    const [midnight, noon] = ['2027-01-06T23:00:00Z', '2027-01-07T11:00:00Z']; // both on Jan 7 in Berlin
    expect(from(midnight, 'en', berlin)).toMatch(/ from Jan 7, 2027\.$/);
    expect(from(noon, 'en', berlin)).toMatch(/ from midday on Jan 7, 2027\.$/);
    expect(from(noon, 'de', berlin)).toMatch(/ ab dem Mittag des 07\.01\.2027 überschritten\.$/);
    expect(from('2027-01-07T12:00:00Z', 'en', berlin)).toMatch(/ from Jan 7, 2027, 7:00 AM\.$/); // 1 PM there
    expect(from(noon, 'en')).toMatch(/ from Jan 7, 2027, 6:00 AM\.$/);
    expect(from(midnight, 'en')).toMatch(/ from Jan 6, 2027, 6:00 PM\.$/);
  });

  it('says who is over capacity where it’s known', () => {
    const { t } = createTranslator('en', { timeZone: 'UTC' });
    const over = { start: '2027-01-07T00:00:00Z', end: '2027-01-10T00:00:00Z', load: 20, capacity: 8 };
    const said = (params: object) => t('booking.over_capacity', { ...over, ...params }).replace(/\s/g, ' ');
    expect(said({ resource_name: 'Ben' })).toBe('Ben is over capacity (Jan 7 – 9, 2027): 20 booked, 8 available.');
    expect(said({})).toBe('Over capacity (Jan 7 – 9, 2027): 20 booked, 8 available.'); // an older server's
  });
});

describe('status messages', () => {
  it('say why a booking can’t change, in each language', () => {
    const en = createTranslator('en');
    const de = createTranslator('de');
    expect(en.t('booking.inactive', { status: 'cancelled' })).toBe(
      'This booking is cancelled: it can only be deleted.',
    );
    expect(de.t('booking.inactive', { status: 'declined' })).toBe(
      'Diese Buchung ist abgelehnt: Sie kann nur noch gelöscht werden.',
    );
    expect(en.t('booking.invalid_transition', { from: 'cancelled', to: 'confirmed' })).toBe(
      'This booking is cancelled, so it can’t be approved.',
    );
    expect(de.t('booking.invalid_transition', { from: 'confirmed', to: 'declined' })).toBe(
      'Diese Buchung ist bestätigt und kann daher nicht abgelehnt werden.',
    );
  });
});

describe('series messages', () => {
  it('say what is wrong with a repeat rule, in each language', () => {
    const en = createTranslator('en');
    const de = createTranslator('de');
    expect(en.t('series.invalid_rule', { reason: 'missing_part', part: 'COUNT' })).toBe(
      'The repeat rule isn’t valid: it needs COUNT or UNTIL.',
    );
    expect(en.t('series.invalid_rule', { reason: 'unknown_part', part: 'BYHOUR' })).toBe(
      'The repeat rule isn’t valid: “BYHOUR” isn’t supported.',
    );
    expect(de.t('series.invalid_rule', { reason: 'invalid_value', part: 'FREQ' })).toBe(
      'Die Wiederholungsregel ist ungültig: der Wert von „FREQ“ ist nicht erlaubt.',
    );
    expect(en.t('series.too_long', { max_occurrences: 500, max_years: 3 })).toBe(
      'A series can have at most 500 occurrences, all within 3 years.',
    );
    expect(de.t('series.empty', { max_years: 3 })).toBe(
      'Die Wiederholungsregel ergibt innerhalb von 3 Jahren nach dem Beginn keinen Termin.',
    );
  });

  it('count the rejected occurrences, in each language', () => {
    expect(createTranslator('en').t('series.rejected', { count: 1 })).toBe(
      'One occurrence was rejected, so nothing was saved.',
    );
    expect(createTranslator('de').t('series.rejected', { count: 3 })).toBe(
      '3 Termine wurden abgelehnt, daher wurde nichts gespeichert.',
    );
  });
});

describe('quota messages', () => {
  const EXCEEDED = {
    quota_id: 'q1',
    name: 'Annual leave',
    subject: 'r1',
    unit: 'days',
    period_start: '2027-01-01',
    period_end: '2027-12-31',
    available: 25,
    used: 26,
    resource_id: 'r1',
    resource_name: 'Alice',
  };

  it('say which quota, for whom and when, with the amounts in its unit', () => {
    expect(createTranslator('en').t('quota.exceeded', EXCEEDED)).toBe(
      'This exceeds “Annual leave” for Alice from Jan 1, 2027 to Dec 31, 2027: 26 days in total, 25 days available.',
    );
    expect(createTranslator('de').t('quota.exceeded', EXCEEDED)).toBe(
      'Damit wird „Annual leave“ für Alice vom 01.01.2027 bis 31.12.2027 überschritten: insgesamt 26 Tage, ' +
        'verfügbar: 25 Tage.',
    );
  });

  it('name the group of a quota per group (M8 spec §14.9)', () => {
    const { resource_id, resource_name, ...rest } = EXCEEDED;
    const lab = { ...rest, name: 'Instrument hours', unit: 'hours', available: 40, used: 41, group_name: 'Lab A' };
    expect(createTranslator('en').t('quota.exceeded', lab)).toBe(
      'This exceeds “Instrument hours” for the group Lab A from Jan 1, 2027 to Dec 31, 2027: 41 hours in total, ' +
        '40 hours available.',
    );
    expect(createTranslator('de').t('quota.exceeded', lab)).toBe(
      'Damit wird „Instrument hours“ für die Gruppe Lab A vom 01.01.2027 bis 31.12.2027 überschritten: ' +
        'insgesamt 41 Stunden, verfügbar: 40 Stunden.',
    );
    const uses = { name: 'Instrument hours', unit: 'hours', amount: 2, remaining: 5, group_name: 'Lab A' };
    expect(createTranslator('en').t('ui.form.uses', uses)).toBe(
      'Uses 2 hours of Instrument hours for the group Lab A: 5 hours left after this booking',
    );
    expect(createTranslator('de').t('ui.form.uses', uses)).toBe(
      'Verbraucht 2 Stunden von Instrument hours für die Gruppe Lab A: danach bleiben 5 Stunden',
    );
  });

  it('leave out the resource and the period when the quota has none', () => {
    const plain = {
      ...EXCEEDED,
      name: 'Room bookings',
      unit: 'bookings',
      period_start: null,
      period_end: null,
      available: 10,
      used: 11,
      resource_id: undefined,
      resource_name: undefined,
    };
    expect(createTranslator('en').t('quota.exceeded', plain)).toBe(
      'This exceeds “Room bookings”: 11 bookings in total, 10 bookings available.',
    );
    expect(createTranslator('de').t('quota.exceeded', plain)).toBe(
      'Damit wird „Room bookings“ überschritten: insgesamt 11 Buchungen, verfügbar: 10 Buchungen.',
    );
  });

  it('leave out the amounts of a subject the user may not see (M3 spec §4.5)', () => {
    const { quota_id, name, period_start, period_end } = EXCEEDED;
    const hidden = { quota_id, name, period_start, period_end };
    expect(createTranslator('en').t('quota.exceeded', hidden)).toBe(
      'This exceeds “Annual leave” from Jan 1, 2027 to Dec 31, 2027.',
    );
    expect(createTranslator('de').t('quota.exceeded', hidden)).toBe(
      'Damit wird „Annual leave“ vom 01.01.2027 bis 31.12.2027 überschritten.',
    );
  });

  it.each([
    ['en', 'days', '2.5 days in total, 1 day available'],
    ['de', 'days', 'insgesamt 2,5 Tage, verfügbar: 1 Tag'],
    ['en', 'hours', '2.5 hours in total, 1 hour available'],
    ['de', 'hours', 'insgesamt 2,5 Stunden, verfügbar: 1 Stunde'],
    ['en', 'working_hours', '2.5 hours in total, 1 hour available'],
    ['de', 'working_hours', 'insgesamt 2,5 Stunden, verfügbar: 1 Stunde'],
    ['en', 'bookings', '3 bookings in total, 1 booking available'],
    ['de', 'bookings', 'insgesamt 3 Buchungen, verfügbar: 1 Buchung'],
    ['en', 'kg', '2.5 in total, 1 available'],
  ] as const)('%s writes amounts in %s', (locale, unit, words) => {
    const used = unit === 'bookings' ? 3 : 2.5;
    expect(createTranslator(locale).t('quota.exceeded', { ...EXCEEDED, unit, used, available: 1 })).toContain(words);
  });

  it('say what a booking uses of a quota, and what it leaves when the user may see that (M5 spec §4.5)', () => {
    const uses = {
      name: 'Annual leave',
      unit: 'days',
      amount: '3',
      remaining: '12',
      period_start: '2027-01-01',
      period_end: '2027-12-31',
    };
    expect(createTranslator('en').t('ui.form.uses', uses)).toBe(
      'Uses 3 days of Annual leave (Jan 1, 2027 – Dec 31, 2027): 12 days left after this booking',
    );
    expect(createTranslator('de').t('ui.form.uses', uses)).toBe(
      'Verbraucht 3 Tage von Annual leave (01.01.2027 – 31.12.2027): danach bleiben 12 Tage',
    );
    const plain = { name: 'Room bookings', unit: 'bookings', amount: 1, remaining: null, period_start: null };
    expect(createTranslator('en').t('ui.form.uses', plain)).toBe('Uses 1 booking of Room bookings');
    expect(createTranslator('de').t('ui.form.uses', plain)).toBe('Verbraucht 1 Buchung von Room bookings');
  });

  it('show the period as calendar dates, whatever the zone', () => {
    const t = createTranslator('en', { timeZone: 'Pacific/Honolulu' }).t;
    expect(t('quota.exceeded', EXCEEDED)).toContain('from Jan 1, 2027 to Dec 31, 2027');
    const de = createTranslator('de', { timeZone: 'Pacific/Kiritimati' }).t;
    expect(de('quota.exceeded', EXCEEDED)).toContain('vom 01.01.2027 bis 31.12.2027');
  });
});

describe('a span of time in a message', () => {
  /** The text with plain spaces: which narrow ones stand around a dash differs from one ICU to the next. */
  const said = (text: string) => text.replace(/\s+/g, ' ');
  const taken = (tag: string, start: string, end: string, timeZone = 'UTC') =>
    said(createTranslator(tag, { timeZone }).t('booking.conflict', { resource_name: 'Microscope', start, end }));

  it('names the day once when it begins and ends on it', () => {
    const [start, end] = ['2027-01-18T12:15:00Z', '2027-01-18T13:30:00Z'];
    expect(taken('en', start, end)).toBe('Microscope is already booked (Jan 18, 2027, 12:15 – 1:30 PM).');
    expect(taken('de', start, end)).toMatch(
      /^Microscope ist bereits belegt \(18\.01\.2027, 12:15 ?– ?13:30( Uhr)?\)\.$/,
    );
  });

  it('says how many there are where more are asked for than that, whoever has them', () => {
    const params = { resource_name: 'Laptop', start: '2027-01-18T12:15:00Z', end: '2027-01-18T13:30:00Z', load: 7 };
    const asked = (tag: string, more: Record<string, unknown>) =>
      createTranslator(tag, { timeZone: 'UTC' }).t('booking.conflict', { ...params, ...more });
    expect(asked('en', { amount: 6, capacity: 5 })).toBe('You asked for 6, but Laptop has only 5 in all.');
    expect(asked('de', { amount: 6, capacity: 5 })).toBe('Angefragt sind 6, Laptop hat aber insgesamt nur 5.');
    expect(asked('en', { capacity: 5 })).toMatch(/^Laptop is already booked \(/);
  });

  it('names both days when it ends on another', () => {
    expect(taken('en', '2027-01-18T12:15:00Z', '2027-01-20T09:00:00Z')).toBe(
      'Microscope is already booked (Jan 18, 2027, 12:15 PM – Jan 20, 2027, 9:00 AM).',
    );
  });

  it('names whole days without a time, the last one included', () => {
    expect(taken('en', '2027-01-18T00:00:00Z', '2027-01-21T00:00:00Z')).toBe(
      'Microscope is already booked (Jan 18 – 20, 2027).',
    );
    expect(taken('en', '2027-01-18T00:00:00Z', '2027-01-19T00:00:00Z')).toBe(
      'Microscope is already booked (Jan 18, 2027).',
    );
  });

  it('knows whole days in the zone it shows, across a change of the clocks too', () => {
    // Berlin's midnights: at +01:00 before March 28, 2027, at +02:00 after it.
    expect(taken('en', '2027-03-26T23:00:00Z', '2027-03-28T22:00:00Z', 'Europe/Berlin')).toBe(
      'Microscope is already booked (Mar 27 – 28, 2027).',
    );
    expect(taken('en', '2027-01-18T00:00:00Z', '2027-01-19T00:00:00Z', 'Europe/Berlin')).toBe(
      'Microscope is already booked (Jan 18, 2027, 1:00 AM – Jan 19, 2027, 1:00 AM).',
    );
  });

  it('knows them where a day begins at one, as the clocks change at midnight', () => {
    // Santiago, September 5, 2027: the clock goes from 0:00 to 1:00.
    expect(taken('en', '2027-09-05T04:00:00Z', '2027-09-06T03:00:00Z', 'America/Santiago')).toBe(
      'Microscope is already booked (Sep 5, 2027).',
    );
  });

  it('takes no day off where the end isn’t after the start', () => {
    expect(taken('en', '2027-01-20T00:00:00Z', '2027-01-20T00:00:00Z')).toBe(
      'Microscope is already booked (Jan 20, 2027, 12:00 AM).',
    );
  });

  /** What `booking.overlap` says of the time, for what is booked in days of Berlin, read in `timeZone`. */
  const booked = (start: string, end: string, { tag = 'en', timeZone = 'America/New_York' } = {}) =>
    said(
      createTranslator(tag, { timeZone, days: { zone: 'Europe/Berlin' } }).t('booking.overlap', {
        resource_name: 'Ana',
        start,
        end,
      }),
    ).replace(/^Ana [^(]*\((.*)\)\.$/, '$1');

  it('says halves of days in words where its bookings have them, whatever zone it shows', () => {
    expect(booked('2027-01-17T23:00:00Z', '2027-01-18T11:00:00Z')).toBe('Jan 18, 2027, the morning');
    expect(booked('2027-01-18T11:00:00Z', '2027-01-18T23:00:00Z')).toBe('Jan 18, 2027, the afternoon');
    expect(booked('2027-01-17T23:00:00Z', '2027-01-20T11:00:00Z')).toBe('Jan 18 – 20, 2027, to midday');
    expect(booked('2027-01-18T11:00:00Z', '2027-01-20T23:00:00Z')).toBe('Jan 18 – 20, 2027, from midday');
    expect(booked('2027-01-18T11:00:00Z', '2027-01-20T11:00:00Z')).toBe('Jan 18 – 20, 2027, from midday to midday');
    expect(booked('2027-01-17T23:00:00Z', '2027-01-18T11:00:00Z', { tag: 'de' })).toBe('18.01.2027, vormittags');
    // Over a change of the clocks too.
    expect(booked('2027-03-27T11:00:00Z', '2027-03-28T10:00:00Z')).toBe('Mar 27 – 28, 2027, from midday to midday');
  });

  it('says whole days as those of its bookings, whatever zone it shows', () => {
    expect(booked('2027-01-17T23:00:00Z', '2027-01-20T23:00:00Z')).toBe('Jan 18 – 20, 2027');
  });

  it('keeps the times in the zone it shows for anything else, and halves of days for what isn’t booked in days', () => {
    expect(booked('2027-01-18T08:30:00Z', '2027-01-18T11:00:00Z')).toBe('Jan 18, 2027, 3:30 – 6:00 AM');
    expect(taken('en', '2027-01-18T00:00:00Z', '2027-01-18T12:00:00Z')).toBe(
      'Microscope is already booked (Jan 18, 2027, 12:00 AM – 12:00 PM).',
    );
  });

  it('takes a host’s dates as they are, too', () => {
    const [start, end] = [new Date('2027-01-18T12:15:00Z'), new Date('2027-01-18T13:30:00Z')];
    expect(
      said(createTranslator('en', { timeZone: 'UTC' }).t('booking.conflict', { resource_name: 'M', start, end })),
    ).toBe('M is already booked (Jan 18, 2027, 12:15 – 1:30 PM).');
  });

  it('leaves a message that doesn’t name it alone, where a time can’t be read', () => {
    for (const zone of [{}, { timeZone: 'UTC' }, { timeZone: 'Europe/Berlin' }]) {
      const { t } = createTranslator('en', { ...zone, messages: [{ 'lab.plain': 'Plain {name}' }] });
      expect(t('lab.plain', { name: 'x', start: '2027-01-18T12:15:00Z', end: '2027-01-18T25:15:00Z' })).toBe('Plain x');
    }
  });

  it('is what the message was given as `when`, where it was given one', () => {
    const { t } = createTranslator('en', { messages: [{ 'lab.busy': 'Busy: {when}' }] });
    const span = { start: '2027-01-18T12:15:00Z', end: '2027-01-18T13:30:00Z' };
    expect(t('lab.busy', { ...span, when: 'in the morning' })).toBe('Busy: in the morning');
  });

  it('stays in the form a plugin or a host wrote it in before', () => {
    const { t } = createTranslator('en', {
      timeZone: 'UTC',
      messages: [{ 'lab.busy': 'Busy from {start, time, short} to {end, time, short}' }],
    });
    expect(said(t('lab.busy', { start: '2027-01-18T12:15:00Z', end: '2027-01-18T13:30:00Z' }))).toBe(
      'Busy from 12:15 PM to 1:30 PM',
    );
  });
});

describe('formatProblem', () => {
  it('says once what two items have to say alike', () => {
    const item = (index: number) => ({
      code: 'booking.concurrent_limit',
      path: ['resources', index],
      params: { max: 2, at: '2026-12-14T00:00:00Z', scope: 'Team A' },
    });
    const twice = problem(422, 'validation_failed', { errors: [item(0), item(1)] });
    expect(createTranslator('en', { timeZone: 'UTC' }).formatProblem(twice)).toBe(
      'At most 2 at once in Team A: that’s exceeded from Dec 14, 2026.',
    );
  });

  const { resource_name, start, end } = SAMPLE_PARAMS;

  it('fills in the conflict params, with times in the browser time zone', () => {
    const en = createTranslator('en');
    const conflict = problem(409, 'booking.conflict', { params: { resource_name, start, end } });
    const text = en.formatProblem(conflict);
    expect(text).toContain('Microscope');
    expect(text).toMatch(/9:00/);
    expect(text).toMatch(/11:00/);
    expect(createTranslator('de').formatProblem(conflict)).toMatch(/Microscope.*09:00/);
  });

  it('shows times in the zone it’s given, e.g. a timeline’s display zone', () => {
    const conflict = problem(409, 'booking.conflict', { params: { resource_name, start, end } });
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

describe('a validation item’s path', () => {
  it('names the place in the request’s body without the word body', () => {
    const en = createTranslator('en');
    expect(en.t('reference.not_found', {}, ['body', 'template'])).toBe(
      '“template” refers to something that doesn’t exist.',
    );
    expect(en.t('value.invalid', {}, ['body', 'weeks', 0, 'from'])).toBe('The value of “weeks.0.from” isn’t valid.');
    expect(en.t('field.required', {}, ['body'])).toBe(en.t('field.required', {}, []));
    expect(en.t('value.invalid', {}, ['query', 'from'])).toBe('The value of “query.from” isn’t valid.');
  });
});

describe('a text that is too short or too long', () => {
  it.each([
    ['en', 'Fill this in.', 'Enter at least 10 characters.', 'Enter at most 5 characters.'],
    ['de', 'Füllen Sie dies aus.', 'Geben Sie mindestens 10 Zeichen ein.', 'Geben Sie höchstens 5 Zeichen ein.'],
  ] as const)('says in %s what to enter', (language, empty, short, long) => {
    const { t } = createTranslator(language);
    const path = ['body', 'name'];
    expect(t('value.invalid', { reason: 'string_too_short', min_length: 1 }, path)).toBe(empty);
    expect(t('value.invalid', { reason: 'string_too_short', min_length: 10 }, path)).toBe(short);
    expect(t('value.invalid', { reason: 'string_too_long', max_length: 5 }, path)).toBe(long);
  });

  it.each([
    ['en', 'Fill this in.', 'Give at least 2 entries.', 'Enter at most 1 character.'],
    ['de', 'Füllen Sie dies aus.', 'Geben Sie mindestens 2 Einträge an.', 'Geben Sie höchstens 1 Zeichen ein.'],
  ] as const)('says in %s the same of a value or a list that isn’t there', (language, empty, few, one) => {
    const { t } = createTranslator(language);
    const path = ['body', 'groups'];
    expect(t('value.invalid', { reason: 'missing' }, path)).toBe(empty);
    expect(t('value.invalid', { reason: 'too_short', min_length: 1, actual_length: 0 }, path)).toBe(empty);
    expect(t('value.invalid', { reason: 'too_short', min_length: 2, actual_length: 1 }, path)).toBe(few);
    expect(t('value.invalid', { reason: 'string_too_long', max_length: 1 }, path)).toBe(one);
  });
});

describe('plugins’ texts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('format a plugin’s code; a code without a text reads as unknown', () => {
    const plain = createTranslator('en');
    expect(plain.t('lab.count', { n: 2 })).toBe(plain.t('unknown'));
    const en = createTranslator('en', { messages: [{ 'lab.count': 'Counted {n}' }] });
    expect(en.t('lab.count', { n: 2 })).toBe('Counted 2');
    const item = { code: 'lab.count', path: ['start'], params: { n: 3 } };
    expect(en.formatProblem(problem(422, 'validation_failed', { errors: [item] }))).toBe('Counted 3');
    expect(en.formatProblem(problem(409, 'lab.count', { params: { n: 4 } }))).toBe('Counted 4');
  });

  it('let a later catalog win over an earlier one and over the built-in texts', () => {
    const en = createTranslator('en', { messages: [{ 'lab.x': 'First', unknown: 'Oops.' }, { 'lab.x': 'Second' }] });
    expect(en.t('lab.x')).toBe('Second');
    expect(en.t('lab.nothing')).toBe('Oops.');
    expect(createTranslator('en').t('lab.nothing')).toBe('Something went wrong.'); // nothing leaks between translators
  });

  it('skip a text that isn’t an ICU message or isn’t text, and warn about each once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const layers: Record<string, string>[] = [
      { 'lab.x': 'Good' },
      { 'lab.x': 'Broken {', 'booking.conflict': 'Also {broken', 'lab.y': 42 as unknown as string },
    ];
    const en = createTranslator('en', { messages: layers });
    expect(en.t('lab.x')).toBe('Good');
    expect(en.t('booking.conflict', SAMPLE_PARAMS)).toBe(createTranslator('en').t('booking.conflict', SAMPLE_PARAMS));
    expect(en.t('lab.y')).toBe(en.t('unknown'));
    createTranslator('en', { messages: layers });
    expect(warn).toHaveBeenCalledTimes(3); // the three texts left out, however many translators read them
  });

  it('are read text by text, as each is said: thousands of them cost a translator nothing before', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const en = createTranslator('en', { messages: [{ 'lab.late': 'Said' }, { 'lab.late': 'Not {said' }] });
    expect(warn).not.toHaveBeenCalled();
    expect([en.t('lab.late'), en.t('lab.late')]).toEqual(['Said', 'Said']);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('fall back to the built-in text when a reworded “unknown” needs params', () => {
    const en = createTranslator('en', { messages: [{ unknown: 'Failed: {reason}' }] });
    expect(en.t('lab.nothing')).toBe('Something went wrong.');
  });

  it('read as text: tags in a text are no markup', () => {
    const en = createTranslator('en', {
      messages: [{ 'lab.markup': '<b>Bold</b> & more {n}', 'lab.img': '<img src=x>' }],
    });
    expect(en.t('lab.markup', { n: 2 })).toBe('<b>Bold</b> & more 2');
    expect(en.t('lab.img')).toBe('<img src=x>');
  });

  it('take any key as a code, even one a plain object has', () => {
    const layer = JSON.parse('{"__proto__": "Proto", "lab.x": "X"}') as Record<string, string>;
    const en = createTranslator('en', { messages: [layer] });
    expect([en.t('__proto__'), en.t('lab.x')]).toEqual(['Proto', 'X']);
    expect([en.t('constructor'), en.t('toString')]).toEqual([en.t('unknown'), en.t('unknown')]);
  });
});

describe('list params', () => {
  const WEEKDAYS_EN = {
    'demo.weekdays.outside': 'On-call shifts only on {days}',
    'demo.weekdays.outside.days.sat': 'Saturday',
    'demo.weekdays.outside.days.sun': 'Sunday',
  };
  const WEEKDAYS_DE = {
    'demo.weekdays.outside': 'Bereitschaft nur am {days}',
    'demo.weekdays.outside.days.sat': 'Samstag',
    'demo.weekdays.outside.days.sun': 'Sonntag',
  };

  it('read each item as its text, <code>.<param>.<item>, joined as words', () => {
    const en = createTranslator('en', { messages: [WEEKDAYS_EN] });
    const de = createTranslator('de', { messages: [WEEKDAYS_DE] });
    expect(en.t('demo.weekdays.outside', { days: ['sat', 'sun'] })).toBe('On-call shifts only on Saturday and Sunday');
    expect(de.t('demo.weekdays.outside', { days: ['sat', 'sun'] })).toBe('Bereitschaft nur am Samstag und Sonntag');
    expect(en.t('demo.weekdays.outside', { days: ['sat'] })).toBe('On-call shifts only on Saturday');
  });

  it('show an item without a text as it is, and numbers in the locale’s digits', () => {
    const en = createTranslator('en', { messages: [WEEKDAYS_EN] });
    expect(en.t('demo.weekdays.outside', { days: ['sat', 'xyz'] })).toBe('On-call shifts only on Saturday and xyz');
    const de = createTranslator('de', { messages: [{ 'lab.sizes': 'Größen: {sizes}' }] });
    expect(de.t('lab.sizes', { sizes: [1.5, 2] })).toBe('Größen: 1,5 und 2');
  });

  it('offer a field’s options as alternatives', () => {
    const params = { options: ['a', 'b', 'c'] };
    expect(createTranslator('en').t('field.invalid_option', params, ['fields', 'size'])).toBe(
      '“size” must be one of: a, b, or c.',
    );
    expect(createTranslator('de').t('field.invalid_option', params, ['fields', 'size'])).toBe(
      '„size“ muss einer dieser Werte sein: a, b oder c.',
    );
  });
});

describe('locale tags (M5 spec §15.1)', () => {
  it('pick the messages by language and keep the whole tag for formats', () => {
    const austrian = createTranslator('de-AT');
    expect(austrian.locale).toBe('de-AT');
    expect(austrian.language).toBe('de');
    expect(austrian.t('ui.nav.today')).toBe(messages.de['ui.nav.today']);
    const french = createTranslator('fr');
    expect(french.language).toBe('en');
    expect(french.t('ui.nav.today')).toBe(messages.en['ui.nav.today']);
  });

  it('format dates the way the whole tag writes them', () => {
    const params = { name: 'Vacation', period_start: '2027-03-05', period_end: '2027-03-31' };
    expect(createTranslator('fr').t('ui.form.uses', { ...params, amount: 1, remaining: 2, unit: 'days' })).toMatch(
      /5 mars/,
    );
    expect(createTranslator('en-GB').t('ui.form.uses', { ...params, amount: 1, remaining: 2, unit: 'days' })).toMatch(
      /5 Mar/,
    );
  });

  it('count with the plurals of the messages’ language, not the tag’s', () => {
    // French and Portuguese count 0 as "one", Russian 21, and Japanese has no "one": English text needs English rules.
    expect(createTranslator('fr').t('ui.bookings_count', { count: 0 })).toBe('0 bookings');
    expect(createTranslator('pt-BR').t('series.rejected', { count: 0 })).toBe(
      '0 occurrences were rejected, so nothing was saved.',
    );
    expect(createTranslator('ru').t('ui.bookings_count', { count: 21 })).toBe('21 bookings');
    expect(createTranslator('ru').t('ui.form.series_more', { count: 21 })).toBe('21 more');
    expect(createTranslator('ja').t('ui.bookings_count', { count: 1 })).toBe('1 booking');
    expect(createTranslator('de-AT').t('ui.bookings_count', { count: 1 })).toBe('1 Buchung');
  });

  it('name units, durations and lists in the messages’ language, with the tag’s digits', () => {
    const uses = { name: 'Vacation', amount: 1, remaining: 2, unit: 'days' };
    expect(createTranslator('th-TH').t('ui.form.uses', uses)).toBe(
      'Uses 1 day of Vacation: 2 days left after this booking',
    );
    expect(createTranslator('ar-EG').t('ui.form.uses', uses)).toBe(
      'Uses ١ day of Vacation: ٢ days left after this booking',
    );
    expect(createTranslator('fr').t('booking.too_short', { min: 'P1DT12H' })).toBe(
      'This booking is too short: it must last at least 1 day, 12 hours.',
    );
    expect(createTranslator('fr').t('field.invalid_option', { options: ['a', 'b', 'c'] }, ['fields', 'size'])).toBe(
      '“size” must be one of: a, b, or c.',
    );
    expect(createTranslator('de-AT').t('booking.too_short', { min: 'PT8H' })).toBe(
      'Diese Buchung ist zu kurz: Sie muss mindestens 8 Stunden dauern.',
    );
  });

  it('write dates in the Gregorian calendar, whatever the tag’s own', () => {
    const params = { name: 'Vacation', period_start: '2027-03-05', period_end: '2027-03-31' };
    const thai = createTranslator('th-TH').t('ui.form.uses', { ...params, amount: 1, remaining: 2, unit: 'days' });
    expect(thai).toMatch(/2027/);
    expect(thai).not.toMatch(/2570/); // the Buddhist year
    const saudi = createTranslator('ar-SA').t('ui.form.uses', { ...params, amount: 1, remaining: 2, unit: 'days' });
    expect(saudi).toMatch(/٢٠٢٧|2027/);
  });

  it('read a broken tag as English', () => {
    const translator = createTranslator('xx_YY!');
    expect(translator.locale).toBe('en');
    expect(translator.language).toBe('en');
  });
});

describe('the pseudo-locale en-XA (M5 spec §15.3)', () => {
  it('wraps every message of ours', () => {
    const { t } = createTranslator('en-XA');
    expect(t('ui.nav.today')).toBe(`⟦${messages.en['ui.nav.today']}⟧`);
    expect(t('booking.conflict', SAMPLE_PARAMS)).toMatch(/^⟦[^⟦⟧]+⟧$/);
  });

  it('wraps each line of a problem, and leaves a server’s detail for an unknown code bare', () => {
    const translator = createTranslator('en-XA');
    const lines = translator
      .formatProblem(
        problem(422, 'validation_failed', {
          errors: [
            { code: 'field.required', path: ['fields', 'serial'], params: {} },
            { code: 'value.invalid', path: ['end'], params: {} },
          ],
        }),
      )
      .split('\n');
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toMatch(/^⟦[^⟦⟧]+⟧$/);
    expect(translator.formatProblem(problem(400, 'plugin.something', { detail: 'Server words' }))).toBe('Server words');
  });

  it('formats as English and starts weeks as English does', () => {
    const translator = createTranslator('en-XA');
    expect(translator.locale).toBe('en-XA');
    expect(translator.language).toBe('en');
  });
});

describe('value.invalid by its reason', () => {
  const item = (reason?: string, path: (string | number)[] = ['field_defs', 1, 'options']) =>
    problem(422, 'validation_failed', {
      errors: [{ code: 'value.invalid', path, params: reason === undefined ? {} : { reason } }],
    });
  const reasons = [
    'duplicate_key',
    'options_only_for_select',
    'options_required',
    'duplicate_option',
    'settings_not_allowed',
    'not_json',
    'required_without_parent',
    'missing_base_week',
    'not_after_start',
    'not_after_from',
    'before_start_date',
    'unknown_pattern',
    'duplicate',
    'date',
    'out_of_range',
    'not_finite',
    // A workspace's booking types, quotas and their grants
    'min_or_max_required',
    'not_a_divisor',
    'shorter_than_min',
    'duration',
    'before_start',
    'fixed',
    'subject',
    'nul_character',
    // M8 part A
    'multiple_only_for_select',
    'too_many',
    'scope_field_type',
    'not_a_principals_field',
    // M8 part D: a handover's `at`
    'future',
    'before_check_out',
    // A template that names what the organization has
    'match_conflict',
    // Fields and rules
    'unique_type',
    'resource_types_only_for_resource',
    'unique_on_resource_types',
    'overlapping_resources',
  ];

  it.each(['en', 'de'])('gives each reason its own sentence in %s, and the generic one otherwise', (tag) => {
    const translator = createTranslator(tag);
    const generic = translator.formatProblem(item());
    const sentences = reasons.map((reason) => translator.formatProblem(item(reason)));
    for (const sentence of sentences) expect(sentence).not.toBe(generic);
    expect(new Set(sentences).size).toBe(reasons.length);
    expect(translator.formatProblem(item('something_new'))).toBe(generic);
    expect(translator.formatProblem(item(undefined, []))).toBe(
      tag === 'en' ? 'The request isn’t valid.' : 'Die Anfrage ist ungültig.',
    );
  });

  it('names the handover state and the refusal while a booking is out', () => {
    const { formatProblem } = createTranslator('en');
    expect(formatProblem(problem(409, 'handover.state', { params: { state: 'not_checked_out' } }))).toBe(
      'This booking isn’t checked out, so there’s nothing to return.',
    );
    expect(formatProblem(problem(409, 'booking.checked_out', { params: { reason: 'needs_approval' } }))).toContain(
      'approval',
    );
    expect(formatProblem(problem(409, 'booking.checked_out'))).toBe('This booking is checked out: return it first.');
  });

  it('names the resource a template finds here as something else', () => {
    const other = problem(422, 'validation_failed', {
      errors: [
        {
          code: 'value.invalid',
          path: ['body', 'template', 'resources', 0, 'type'],
          params: { reason: 'matched_type_differs', name: 'Confocal microscope' },
        },
      ],
    });
    expect(createTranslator('en').formatProblem(other)).toBe(
      '“Confocal microscope” already exists here with another resource type.',
    );
    expect(createTranslator('de').formatProblem(other)).toBe(
      '„Confocal microscope“ gibt es hier schon mit einem anderen Ressourcentyp.',
    );
  });

  it('says that a substitute’s last day comes before the first', () => {
    const early = problem(422, 'validation_failed', {
      errors: [{ code: 'value.invalid', path: ['body', 'end'], params: { reason: 'end_before_start' } }],
    });
    expect(createTranslator('en').formatProblem(early)).toBe('The last day can’t be before the first day.');
  });

  it('says how long a list may be, not a number of days', () => {
    const tooLong = problem(422, 'validation_failed', {
      errors: [{ code: 'value.invalid', path: ['resources'], params: { reason: 'too_long', max_length: 100 } }],
    });
    expect(createTranslator('en').formatProblem(tooLong)).toBe('This list is too long: at most 100 entries.');
    expect(createTranslator('de').formatProblem(tooLong)).toBe('Diese Liste ist zu lang: höchstens 100 Einträge.');
  });

  it('says what is wrong in words a form’s reader understands', () => {
    const { formatProblem } = createTranslator('en');
    expect(formatProblem(item('duplicate_key'))).toBe('Two fields have the same key.');
    expect(formatProblem(item('missing_base_week'))).toBe(
      'Exactly one working week must apply from the start, without a “From” date.',
    );
    expect(formatProblem(item('generic' as string))).toBe('The value of “field_defs.1.options” isn’t valid.');
  });
});
