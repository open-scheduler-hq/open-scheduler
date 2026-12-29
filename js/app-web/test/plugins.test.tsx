import {
  createRegistry,
  type Registry,
  type SettingsPanelContext,
  type SettingsPanelContribution,
} from '@open-scheduler/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { json } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

const DEMO_UI = '/v1/plugins/demo/ui.js?v=0123456789abcdef';

function pluginOut(name: string, overrides: Record<string, unknown> = {}) {
  return {
    name,
    version: '1.0.0',
    builtin: false,
    routes: false,
    permissions: [],
    field_types: [],
    rule_kinds: [],
    field_types_without_settings: [],
    rule_kinds_without_settings: [],
    templates: [],
    messages: {},
    notice_kinds: [],
    channels: [],
    ui: null,
    ...overrides,
  };
}

/** A UI module whose plugin adds `panels`; `mounted` records each mount and its cleanup. */
function demoModule(panels: Partial<SettingsPanelContribution>[]) {
  const mounted: { context: SettingsPanelContext; cleaned: boolean }[] = [];
  const module = {
    default: {
      name: 'demo-ui',
      register(registry: Registry) {
        for (const panel of panels) {
          registry.add('settingsPanels', {
            id: 'demo.panel',
            plugin: 'demo-ui',
            requires: 'demo',
            scope: 'user',
            title: 'demo.title',
            mount(element: HTMLElement, context: SettingsPanelContext) {
              element.textContent = 'Demo panel body';
              const record = { context, cleaned: false };
              mounted.push(record);
              return () => {
                record.cleaned = true;
              };
            },
            ...panel,
          } as SettingsPanelContribution);
        }
      },
    },
  };
  return { module, mounted };
}

function api(plugins: unknown[]) {
  return apiFor(sessionOut(), undefined, {
    'GET /api/v1/plugins': () => json(plugins),
    'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null, actions: {} }),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/app/v1/me': () =>
      json({ ...sessionOut().user, created_at: '2026-01-01T00:00:00Z', totp: false, has_password: true }),
    'GET /api/app/v1/me/notifications': () => json({ channels: ['inbox'], kinds: [] }),
    'PUT /api/app/v1/session/organization': (request) =>
      json(sessionOut({ current_organization: (request.body as { organization_id: string }).organization_id })),
  });
}

const DEMO = pluginOut('demo', { ui: DEMO_UI, messages: { 'demo.title': 'Demo settings' } });

describe('the plugins’ settings panels', () => {
  it('lists the user panels of the active plugins, titled in the language, beside the organization’s settings', async () => {
    const registry = createRegistry();
    const { module } = demoModule([
      {},
      { id: 'demo.tenant', scope: 'tenant', title: 'Tenant only' },
      { id: 'other.panel', requires: 'other', title: 'Other plugin' },
    ]);
    const importModule = vi.fn(async () => module);
    renderApp('/o/a/settings/notifications', api([DEMO]), { plugins: { registry, importModule } });
    const nav = await screen.findByRole('navigation', { name: 'Settings' });
    const link = await within(nav).findByRole('link', { name: 'Demo settings' });
    expect(link.getAttribute('href')).toBe('/o/a/settings/panels/demo.panel');
    expect(within(nav).queryByRole('link', { name: 'Tenant only' })).toBeNull();
    expect(within(nav).queryByRole('link', { name: 'Other plugin' })).toBeNull();
    expect(within(nav).queryByRole('link', { name: 'Calendar feeds' })).toBeNull();
    expect(importModule).toHaveBeenCalledWith(expect.stringMatching(/\/api\/v1\/plugins\/demo\/ui\.js\?v=/));
  });

  it('shows the built-in calendar feeds panel when the server has ics', async () => {
    renderApp('/o/a/settings/notifications', api([pluginOut('ics', { builtin: true })]), {
      plugins: { registry: createRegistry() },
    });
    const nav = await screen.findByRole('navigation', { name: 'Settings' });
    expect((await within(nav).findByRole('link', { name: 'Calendar feeds' })).getAttribute('href')).toBe(
      '/o/a/settings/panels/ics.feeds',
    );
  });

  it('mounts a panel with the library client and the language, and unmounts it on leaving', async () => {
    const { module, mounted } = demoModule([{}]);
    renderApp('/o/a/settings/panels/demo.panel', api([DEMO]), {
      plugins: { registry: createRegistry(), importModule: async () => module },
    });
    expect(await screen.findByText('Demo panel body')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Demo settings' })).toBeTruthy();
    expect(mounted).toHaveLength(1);
    expect(mounted[0]?.context.locale).toBe('en');
    expect(mounted[0]?.context.translator.t('demo.title')).toBe('Demo settings');
    expect(typeof mounted[0]?.context.client.GET).toBe('function');
    fireEvent.click(screen.getByRole('link', { name: 'Profile' }));
    await waitFor(() => expect(mounted[0]?.cleaned).toBe(true));
    expect(screen.queryByText('Demo panel body')).toBeNull();
  });

  it('names a plugin’s notice kinds by the plugin’s own texts, and never by their codes', async () => {
    const demo = pluginOut('demo', { messages: { 'demo.due.name': 'A loan is due', 'demo.due.title': '{x} is due' } });
    const kinds = ['demo.due', 'demo.other'].map((kind) => ({
      kind,
      email_default: true,
      channels: { inbox: true },
    }));
    renderApp(
      '/o/a/settings/notifications',
      apiFor(sessionOut(), undefined, {
        'GET /api/v1/plugins': () => json([demo]),
        'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null, actions: {} }),
        'GET /api/v1/notices/count': () => json({ unread: 0 }),
        'GET /api/app/v1/me/notifications': () => json({ channels: ['inbox'], kinds }),
      }),
      { plugins: { registry: createRegistry() } },
    );
    expect(await screen.findByRole('rowheader', { name: 'A loan is due' })).toBeTruthy();
    expect(screen.getByRole('rowheader', { name: 'Other notifications' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('demo.');
  });

  it('shows a plain title as it is', async () => {
    const { module } = demoModule([{ title: 'Ticket sync' }]);
    renderApp('/o/a/settings/panels/demo.panel', api([DEMO]), {
      plugins: { registry: createRegistry(), importModule: async () => module },
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Ticket sync' })).toBeTruthy();
  });

  it('titles a panel without its text by a neutral word, in the list and on its page', async () => {
    const { module } = demoModule([{ title: 'demo.gone.title' }]);
    renderApp('/o/a/settings/panels/demo.panel', api([DEMO]), {
      plugins: { registry: createRegistry(), importModule: async () => module },
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('demo.gone');
  });

  it('has no page for a panel whose plugin isn’t active', async () => {
    const { module } = demoModule([{ id: 'other.panel', requires: 'other' }]);
    renderApp('/o/a/settings/panels/other.panel', api([DEMO]), {
      plugins: { registry: createRegistry(), importModule: async () => module },
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
  });

  it('says when the plugins couldn’t be read, and reads them again on asking', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fake = api([DEMO]);
    let failing = true;
    fake.route('GET /api/v1/plugins', () => (failing ? json({}, 503) : json([DEMO])));
    const { module } = demoModule([{}]);
    renderApp('/o/a/settings/panels/demo.panel', fake, {
      plugins: { registry: createRegistry(), importModule: async () => module },
    });
    expect((await screen.findByRole('alert')).textContent).toBe('The plugins’ settings couldn’t be loaded.');
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Demo panel body')).toBeTruthy();
  });

  it('reads the plugins once per organization', async () => {
    const fake = api([DEMO]);
    const { module } = demoModule([{}]);
    renderApp('/o/a/settings/notifications', fake, {
      plugins: { registry: createRegistry(), importModule: async () => module },
    });
    const listed = () => fake.requests.filter((request) => request.path === '/api/v1/plugins');
    await screen.findByRole('link', { name: 'Demo settings' });
    const once = listed().length;
    expect(once).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('link', { name: 'Profile' }));
    await screen.findByLabelText('Name');
    fireEvent.click(await screen.findByRole('link', { name: 'Demo settings' }));
    await screen.findByText('Demo panel body');
    expect(listed()).toHaveLength(once);
    fireEvent.click(screen.getByRole('button', { name: 'Organization: Acme. Switch organization' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Beta' }));
    await waitFor(() => expect(listed().length).toBe(2 * once));
    expect(listed().at(-1)?.headers.get('X-Open-Scheduler-Organization')).toBe('b');
  });
});

describe('a plugin whose script couldn’t be loaded', () => {
  const LINE = 'What the plugin Demo desk adds to the pages couldn’t be loaded.';
  const named = pluginOut('demo', {
    ui: DEMO_UI,
    messages: { 'demo.title': 'Demo settings', 'demo.plugin.name': 'Demo desk' },
  });
  /** Alice, an admin of the organization or not, while the script fails or once it comes. */
  function open(options: { admin?: boolean; language?: 'en' | 'de'; plugins?: unknown[]; broken?: boolean } = {}) {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fake = api(options.plugins ?? [named]);
    const session = sessionOut();
    session.user.locale = options.language ?? 'en';
    fake.route('GET /api/app/v1/session', () => json(session));
    fake.route('GET /api/v1/me', () =>
      json({ user: { id: 'u-alice', display_name: 'Alice', groups: [] }, tenant_admin: options.admin !== false }),
    );
    const { module } = demoModule([{}]);
    const script = { fails: true };
    const importModule = vi.fn(async () => {
      if (script.fails) throw new TypeError('Failed to fetch dynamically imported module');
      return module;
    });
    renderApp('/o/a/settings/notifications', fake, {
      plugins: { registry: createRegistry(), importModule: options.broken ? async () => ({}) : importModule },
    });
    return { script, importModule };
  }

  it('is named to an admin over the page, who can try it again', async () => {
    const { script, importModule } = open();
    expect(await screen.findByText(LINE)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull(); // it interrupts nobody
    expect(screen.queryByRole('link', { name: 'Demo settings' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(importModule).toHaveBeenCalledTimes(2));
    expect(screen.getByText(LINE)).toBeTruthy();
    script.fails = false;
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Try again' }) as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // What it adds is there, without another page being opened.
    expect(await screen.findByRole('link', { name: 'Demo settings' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(LINE)).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });

  it('is still named when trying again can’t help: its script came, but is no plugin’s', async () => {
    open({ broken: true });
    expect(await screen.findByText(LINE)).toBeTruthy();
    const button = () => screen.getByRole('button', { name: 'Try again' }) as HTMLButtonElement;
    fireEvent.click(button());
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(screen.getByText(LINE)).toBeTruthy();
  });

  it('is closed by the admin, and stays closed on the next page', async () => {
    open();
    await screen.findByText(LINE);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(LINE)).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    fireEvent.click(screen.getByRole('link', { name: 'Profile' }));
    await screen.findByLabelText('Name');
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it('is no line for who isn’t an admin: they can do nothing about it', async () => {
    const { importModule } = open({ admin: false });
    await screen.findByRole('heading', { level: 1, name: 'Notifications' });
    await waitFor(() => expect(importModule).toHaveBeenCalled());
    await act(async () => new Promise((done) => setTimeout(done, 100)));
    expect(screen.queryByText(/couldn’t be loaded/)).toBeNull();
  });

  it('names several, in German too', async () => {
    const other = pluginOut('other', { ui: '/v1/plugins/other/ui.js?v=0123456789abcdef' });
    open({ language: 'de', plugins: [named, other] });
    const text = 'Was die Plugins Demo desk und other auf den Seiten ergänzen, konnte nicht geladen werden.';
    expect(await screen.findByText(text)).toBeTruthy();
  });
});
