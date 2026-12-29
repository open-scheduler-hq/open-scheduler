// @vitest-environment happy-dom
import { type Booking, createApiClient, type Schemas, TimelineController } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { type PluginsHost, ViewPlugins } from '../src/views/view-plugins';

function host(visible: PluginsHost['visible']): PluginsHost {
  const client = createApiClient({ baseUrl: 'https://scheduler.example/', fetch: async () => new Response('{}') });
  return {
    controller: new TimelineController({ client, workspaceId: 'w1', timeZone: 'UTC' }),
    options: { apiBase: 'https://scheduler.example/', locale: 'en' },
    visible,
    toast: () => undefined,
    dialog: async () => null,
    reload: async () => undefined,
    actionFailed: () => undefined,
    textsChanged: () => undefined,
  };
}

describe('ViewPlugins: the view context', () => {
  it('gives the range shown, as instants', () => {
    const context = new ViewPlugins(
      host({ start: new Date('2026-12-14T00:00:00Z'), end: new Date('2026-12-21T00:00:00Z') }),
    ).viewContext();
    expect(context?.range).toEqual({
      start: new Date('2026-12-14T00:00:00Z'),
      end: new Date('2026-12-21T00:00:00Z'),
    });
  });

  it('gives a view without a range (the approvals inbox) a context whose range is null', () => {
    expect(new ViewPlugins(host(null)).viewContext()?.range).toBeNull();
  });

  it('gives none before the view shows anything', () => {
    expect(new ViewPlugins(host(undefined)).viewContext()).toBeUndefined();
  });
});

describe('ViewPlugins: the words for a type’s times', () => {
  it('say them as days for a type of days, in the workspace’s zone, and as ever for any other', () => {
    const made = host(null);
    const controller = made.controller as TimelineController;
    controller.daysOf = (type) => (type === 'half' ? { zone: 'Europe/Berlin' } : null);
    const plugins = new ViewPlugins(made);
    plugins.syncTranslator('en');
    const span = { resource_name: 'Ana', start: '2027-01-18T11:00:00Z', end: '2027-01-18T23:00:00Z' };
    const said = (type?: string) => plugins.wordsFor(type).t('booking.overlap', span).replace(/\s/g, ' ');
    expect(said('half')).toContain('(Jan 18, 2027, the afternoon)');
    expect(said('hour')).toContain('(Jan 18, 2027, 11:00 AM – 11:00 PM)');
    expect(plugins.wordsFor(undefined)).toBe(plugins.translator);
    // In another language, that one's.
    plugins.syncTranslator('de');
    expect(said('half')).toContain('(18.01.2027, nachmittags)');
  });
});

describe('ViewPlugins: a booking’s context', () => {
  const booking = {
    id: 'b1',
    workspace_id: 'w1',
    booking_type_id: 't1',
    start: '2026-12-14T09:00:00Z',
    end: '2026-12-14T10:00:00Z',
    resources: [{ resource_id: 'r1', amount: 1 }],
    fields: {},
    description: 'Team sync',
    metadata: {},
    external_id: null,
    created_by: 'u-desk',
    booked_for: 'u-ada',
    status: 'confirmed',
    version: 1,
    series_id: null,
    recurrence_id: null,
    approval_stage: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
  } as unknown as Booking;

  function listed(users: { id: string; display_name: string }[]) {
    const made = host(null);
    (made.controller as TimelineController).takeList({ bookings: [booking], allowed: { b1: ['update'] }, users });
    return new ViewPlugins(made);
  }

  it('names its people as the read gave them, and nobody it didn’t name', () => {
    const ctx = listed([
      { id: 'u-ada', display_name: 'Ada' },
      { id: 'u-blank', display_name: '' },
    ]).bookingContext('b1', ['update']);
    expect(ctx?.personName('u-ada')).toBe('Ada');
    expect(ctx?.personName('u-desk')).toBe('');
    expect(ctx?.personName('u-blank')).toBe('');
    expect(ctx?.personName(null)).toBe('');
    // Somebody without an account, who booked through a link.
    expect(ctx?.personName('open-scheduler:guest:0190')).toBe('Visitor');
  });

  it('gives a bar the name a plugin gives the booking, else none: its type’s then', () => {
    const plugins = listed([{ id: 'u-ada', display_name: 'Ada' }]);
    const context = () => plugins.bookingContext('b1', ['update']);
    expect(plugins.barName(context)).toBe('');
    plugins.registry.add('barName', {
      id: 'who',
      plugin: 't',
      render: (ctx) => ctx.booking.description || ctx.personName(ctx.booking.booked_for),
    });
    expect(plugins.barName(context)).toBe('Team sync');
    expect(plugins.barName(() => undefined)).toBe('');
  });

  it('gives a row the note a plugin has about its resource, from a copy of it; none where there is no resource', () => {
    const plugins = listed([]);
    const camera = { id: 'r1', name: 'Old camera', active_until: '2026-12-28' } as Schemas['ResourceOut'];
    expect(plugins.resourceNote(() => camera)).toBe('');
    plugins.registry.add('resourceNote', {
      id: 'until',
      plugin: 't',
      render: ({ resource, workspaceId }) => {
        const said = `${workspaceId}: until ${resource.active_until}`;
        (resource as { active_until: unknown }).active_until = null;
        return said;
      },
    });
    expect(plugins.resourceNote(() => camera)).toBe('w1: until 2026-12-28');
    expect(camera.active_until).toBe('2026-12-28');
    expect(plugins.resourceNote(() => undefined)).toBe('');
  });
});
