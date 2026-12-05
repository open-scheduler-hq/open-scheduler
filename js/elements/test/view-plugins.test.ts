// @vitest-environment happy-dom
import { createApiClient, TimelineController } from '@open-scheduler/core';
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
