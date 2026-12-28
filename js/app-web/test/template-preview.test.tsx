/**
 * The template preview (M9 spec §3.5): the facts `describe` answers, worded in the UI's language
 * with plurals; the core's rule kinds in sentences, a plugin's by its name with its settings; the tree to three levels,
 * then "and N more".
 */
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TemplatePreview } from '../src/admin/template-preview';
import type { TemplatePreviewOut } from '../src/api/types';
import { I18nProvider } from '../src/i18n/provider';

const PREVIEW: TemplatePreviewOut = {
  workspace: { name: 'Lab', time_zone: 'Europe/Berlin', views: {} },
  resource_types: [
    {
      name: 'Microscope',
      fields: [
        { key: 'qualified', name: 'Qualified', type: 'principals', required: false },
        { key: 'room', name: 'Room', type: 'select', required: true },
      ],
      resources: 3,
    },
    { name: 'Sorter', fields: [], resources: 1 },
  ],
  tree: [
    {
      label: 'Imaging',
      resource: null,
      more: 0,
      children: [
        { label: null, resource: 'Microscope 1', children: [], more: 0 },
        { label: 'Room 2', resource: null, children: [], more: 4 },
      ],
    },
  ],
  booking_types: [
    {
      name: 'Instrument time',
      color: '#2563eb',
      granularity: 'PT30M',
      approval_stages: 1,
      quotas: ['Monthly hours'],
      rules: [
        { kind: 'notice', settings: { min: 'P1D', max: null }, on_violation: 'reject' },
        { kind: 'duration', settings: { min: 'PT30M', max: 'PT4H' }, on_violation: 'reject' },
        { kind: 'allowed_users', settings: { field: 'qualified', if_empty: 'anyone' }, on_violation: 'reject' },
        { kind: 'concurrent', settings: { max: 2, scope: 'group', booking_types: [] }, on_violation: 'warn' },
        { kind: 'overlap', settings: { booking_types: ['Maintenance'] }, on_violation: 'reject' },
        { kind: 'working_time', settings: { scope: 'endpoints' }, on_violation: 'reject' },
        { kind: 'working_time', settings: { scope: 'some' }, on_violation: 'reject' },
        { kind: 'lab.training', settings: { course: 'safety' }, on_violation: 'reject' },
      ],
    },
    { name: 'Maintenance', color: null, granularity: null, approval_stages: 0, quotas: [], rules: [] },
  ],
  quotas: [
    {
      name: 'Monthly hours',
      booking_types: ['Instrument time'],
      allowance: 20,
      unit: 'hours',
      per: 'user',
      period: 'month',
    },
  ],
  blocked_periods: [{ name: 'Christmas', start: '2026-12-24', end: '2026-12-27' }],
  assignments: [
    { role: 'member', principal: null },
    { role: 'approver', principal: { kind: 'group', id: 'lab-heads' } },
  ],
  samples: 1,
};

function show(preview: TemplatePreviewOut, tag = 'en') {
  render(
    <I18nProvider tag={tag}>
      <TemplatePreview preview={preview} />
    </I18nProvider>,
  );
  return screen.getByRole('region', { name: tag === 'en' ? 'What it makes' : 'Was entsteht' });
}

/** Each list item's own text, without the lists and notes inside it. */
function lines(region: HTMLElement): string[] {
  return within(region)
    .getAllByRole('listitem')
    .map((item) => {
      const own = item.cloneNode(true) as HTMLElement;
      for (const inner of own.querySelectorAll('ul, p')) inner.remove();
      return own.textContent?.trim() ?? '';
    });
}

describe('the template preview', () => {
  it('words the workspace, the resource types with their counts and fields, and the samples', () => {
    const region = show(PREVIEW);
    expect(within(region).getByText('The workspace Lab, in Europe/Berlin')).toBeTruthy();
    const items = lines(region);
    expect(items).toContain('Microscope: 3 resources');
    expect(items).toContain('Sorter: 1 resource');
    expect(
      within(region).getByText('Fields: Qualified (People and groups), Room (Choice list, required)'),
    ).toBeTruthy();
    expect(within(region).getByText('1 sample booking')).toBeTruthy();
  });

  it.each([
    ['en', 'Fields: Site (Location), Ticket (demo.ticket), Manager (Resource)', 'Only people with a qualification'],
    ['de', 'Felder: Site (Standort), Ticket (demo.ticket), Manager (Ressource)', 'Nur für Eingewiesene'],
  ])('calls a plugin’s field type and rule by the names it brings, else by their own (%s)', (tag, fields, rule) => {
    const field = (name: string, type: string) => ({ key: name.toLowerCase(), name, type, required: false });
    const [booked] = PREVIEW.booking_types;
    if (!booked) throw new Error('no booking type');
    const region = show(
      {
        ...PREVIEW,
        resource_types: [
          {
            name: 'Person',
            fields: [field('Site', 'products.location'), field('Ticket', 'demo.ticket'), field('Manager', 'resource')],
            resources: 0,
          },
        ],
        booking_types: [{ ...booked, rules: [{ kind: 'products.qualified', settings: {}, on_violation: 'reject' }] }],
      },
      tag,
    );
    expect(within(region).getByText(fields)).toBeTruthy();
    expect(lines(region)).toContain(rule);
  });

  it('words each core rule kind, a plugin’s by its name with its settings, and the approval and quotas', () => {
    const region = show(PREVIEW);
    const items = lines(region);
    for (const text of [
      'Booked at least 1 day ahead',
      'Lasting 30 minutes to 4 hours',
      'Only the people in Qualified',
      'At most 2 at once in the group (a warning)',
      'No overlap with Maintenance',
      'Starting and ending in working time',
      'With at least some working time in it',
      'lab.training: {"course":"safety"}',
    ]) {
      expect(items).toContain(text);
    }
    expect(within(region).getByText('Approved in 1 stage; counted by Monthly hours')).toBeTruthy();
    expect(within(region).getByText('No approval')).toBeTruthy();
    expect(items).toContain('Monthly hours: 20 Hours per person booked for, each Month');
    expect(items).toContain('Christmas: Dec 24, 2026 to Dec 27, 2026');
    expect(items).toContain('Member: everyone');
    expect(items).toContain('Approver: the group lab-heads');
  });

  it('words a blocked period’s times as dates, with the time of day in the workspace’s zone when it has one', () => {
    const region = show({
      ...PREVIEW,
      blocked_periods: [
        { name: 'Year end', start: '2026-12-24T00:00:00+01:00', end: '2027-01-02T00:00:00+01:00' },
        { name: 'Service', start: '2027-01-04T08:00:00Z', end: '2027-01-04T12:00:00Z' },
        { name: 'Odd', start: { $relative: { days: 1 } }, end: null },
      ],
    });
    const items = lines(region);
    const at = (iso: string) =>
      new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Berlin' }).format(
        new Date(iso),
      );
    expect(items).toContain('Year end: Dec 24, 2026 to Jan 2, 2027');
    expect(items).toContain(`Service: ${at('2027-01-04T08:00:00Z')} to ${at('2027-01-04T12:00:00Z')}`);
    expect(items).toContain('Odd');
    expect(items.join(' ')).not.toContain('$relative');
  });

  it('shows the tree to three levels, then how many more', () => {
    const region = show(PREVIEW);
    const tree = within(region).getByRole('list', { name: 'Tree' });
    expect(within(tree).getByText('Imaging')).toBeTruthy();
    expect(within(tree).getByText('Microscope 1')).toBeTruthy();
    expect(within(tree).getByText('and 4 more')).toBeTruthy();
  });

  it('speaks German under German', () => {
    const region = show(PREVIEW, 'de');
    const items = lines(region);
    expect(items).toContain('Microscope: 3 Ressourcen');
    expect(items).toContain('Mindestens 1 Tag im Voraus gebucht');
    expect(items).toContain('Nur die Personen in Qualified');
    expect(items).toContain('Höchstens 2 gleichzeitig in der Gruppe (eine Warnung)');
    expect(within(region).getByText('1 Beispielbuchung')).toBeTruthy();
    expect(within(within(region).getByRole('list', { name: 'Baum' })).getByText('und 4 weitere')).toBeTruthy();
  });

  it('says what a template leaves to its parameters, and says nothing of empty sections', () => {
    const region = show({
      ...PREVIEW,
      workspace: { name: 'Lab', time_zone: null, views: {} },
      tree: [],
      quotas: [],
      blocked_periods: [],
      assignments: [],
      samples: 0,
    });
    expect(within(region).getByText('The workspace Lab, in the time zone its parameters give')).toBeTruthy();
    expect(within(region).queryByRole('list', { name: 'Tree' })).toBeNull();
    expect(within(region).queryByText(/sample booking/)).toBeNull();
  });

  it('keys same-named types and quotas apart, and names a role that is no preset as it is', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const twice = {
      ...PREVIEW,
      resource_types: [PREVIEW.resource_types[1], PREVIEW.resource_types[1]],
      booking_types: [PREVIEW.booking_types[1], PREVIEW.booking_types[1]],
      quotas: [PREVIEW.quotas[0], PREVIEW.quotas[0]],
      assignments: [{ role: 'lab-lead', principal: null }],
    } as TemplatePreviewOut;
    const region = show(twice);
    expect(within(region).getAllByText('Maintenance')).toHaveLength(2);
    expect(errors.mock.calls.filter((call) => /same key/.test(String(call[0])))).toEqual([]);
    expect(within(region).getByText('lab-lead: everyone')).toBeTruthy();
    errors.mockRestore();
  });
});
