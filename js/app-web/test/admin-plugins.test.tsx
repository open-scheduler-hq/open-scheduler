/**
 * The server's plugins in the admin area: a card per plugin with what it adds; the
 * tenant settings panels under the plugin each requires (or "Other panels"), each mounted on its own page without a
 * workspace and unmounted on leaving.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createRegistry,
  type Registry,
  type SettingsPanelContext,
  type SettingsPanelContribution,
} from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { adminApi, pluginOut } from './admin';
import { type Handler, json, refused } from './fake-api';
import { renderApp } from './render';

const DEMO_UI = '/v1/plugins/demo/ui.js?v=0123456789abcdef';
const DEMO = pluginOut('demo', {
  version: '1.2.0',
  ui: DEMO_UI,
  permissions: ['demo.audit'],
  field_types: ['demo.ticket', 'demo.note'],
  messages: { 'demo.title': 'Demo settings' },
});
const CSV = pluginOut('csv', {
  version: '0.1.0',
  builtin: true,
  messages: { 'csv.plugin.name': 'CSV files', 'csv.plugin.about': 'Bookings as files for a spreadsheet.' },
});

function host() {
  const mounted: { context: SettingsPanelContext; cleaned: boolean }[] = [];
  const panel = (overrides: Partial<SettingsPanelContribution>) =>
    ({
      id: 'demo.tenant',
      plugin: 'demo-ui',
      requires: 'demo',
      scope: 'tenant',
      title: 'demo.title',
      mount(element: HTMLElement, context: SettingsPanelContext) {
        element.textContent = 'Demo panel body';
        const record = { context, cleaned: false };
        mounted.push(record);
        return () => {
          record.cleaned = true;
        };
      },
      ...overrides,
    }) as SettingsPanelContribution;
  const registry = createRegistry();
  registry.add(
    'settingsPanels',
    panel({ id: 'loose.tenant', plugin: 'loose-ui', requires: undefined, title: 'Loose settings' }),
  );
  const module = {
    default: {
      name: 'demo-ui',
      register(target: Registry) {
        target.add('settingsPanels', panel({}));
        target.add('settingsPanels', panel({ id: 'demo.user', scope: 'user', title: 'Demo for me' }));
        target.add('settingsPanels', panel({ id: 'demo.space', scope: 'workspace', title: 'Demo per workspace' }));
      },
    },
  };
  return { plugins: { registry, importModule: async () => module }, mounted };
}

function api(routes: Record<string, Handler> = {}) {
  return adminApi({ 'GET /api/v1/plugins': () => json([CSV, DEMO, pluginOut('bare')]), ...routes });
}

describe('the plugins in the admin area', () => {
  it('shows a card per plugin with its version, whether it’s built in, and what it adds', async () => {
    const { plugins } = host();
    renderApp('/o/a/admin/plugins', api(), { plugins });
    const demo = within(await screen.findByRole('region', { name: 'demo' }));
    expect(demo.getByText('Version 1.2.0')).toBeTruthy();
    expect(demo.queryByText('Built in')).toBeNull();
    expect(demo.getByText('Field types (2): demo.ticket · demo.note')).toBeTruthy();
    expect(demo.getByText('Permissions (1): demo.audit')).toBeTruthy();
    expect(demo.getByText('A user interface module')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'CSV files' })).getByText('Built in')).toBeTruthy();
    const bare = within(screen.getByRole('region', { name: 'bare' }));
    expect(bare.getByText('Adds nothing to these lists.')).toBeTruthy();
  });

  it('calls a plugin and its permissions by the names it brings, with what it is for', async () => {
    const { plugins } = host();
    const named = pluginOut('demo', {
      version: '1.2.0',
      permissions: ['demo.audit', 'demo.close'],
      channels: ['demo.chat'],
      messages: {
        'demo.plugin.name': 'Demo desk',
        'demo.plugin.about': 'Shows what a plugin can do.',
        'demo.permission.audit': 'Read the audit',
      },
    });
    renderApp(
      '/o/a/admin/plugins',
      api({
        'GET /api/v1/plugins': () =>
          json([
            CSV,
            pluginOut('email', { channels: ['email.email'], messages: { 'email.plugin.name': 'Email' } }),
            named,
          ]),
      }),
      { plugins },
    );
    const demo = within(await screen.findByRole('region', { name: 'Demo desk' }));
    expect(demo.getByText('Shows what a plugin can do.')).toBeTruthy();
    // Its own name too: what the server's settings know it by.
    expect(demo.getByText('demo')).toBeTruthy();
    expect(demo.getByText('Permissions (2): Read the audit · demo.close')).toBeTruthy();
    expect(demo.getByText('Notification channels (1): demo.chat')).toBeTruthy();
    const email = within(screen.getByRole('region', { name: 'Email' }));
    expect(email.getByText('Notification channels (1): Email')).toBeTruthy();
    const csv = within(screen.getByRole('region', { name: 'CSV files' }));
    expect(csv.getByText(/spreadsheet/)).toBeTruthy();
    expect(csv.queryByText('Adds nothing to these lists.')).toBeNull();
  });

  it('says which ways notices go out, and that another one needs a plugin', async () => {
    const { plugins } = host();
    const ways = { 'GET /api/app/v1/me/notifications': () => json({ channels: ['inbox', 'email.email'], kinds: [] }) };
    renderApp('/o/a/admin/plugins', api(ways), { plugins });
    const said = await screen.findByText(
      /^Notifications go out by: Inbox, Email\. Another way, such as a chat, needs a plugin\./,
    );
    // The guide's sections are numbered: the link follows when one comes before it.
    const guide = readFileSync(join(__dirname, '../../../docs/getting-started.md'), 'utf8');
    const heading = /^## (\d+)\. Notifications$/m.exec(guide);
    const href = within(said).getByRole('link').getAttribute('href');
    expect(href?.split('/docs/')[1]).toBe(`getting-started.md#${heading?.[1]}-notifications`);
  });

  it('leaves the ways out when they can’t be read: the plugins are what the page is for', async () => {
    const { plugins } = host();
    renderApp('/o/a/admin/plugins', api({ 'GET /api/app/v1/me/notifications': () => refused(500, 'internal') }), {
      plugins,
    });
    await screen.findByRole('region', { name: 'demo' });
    expect(screen.queryByText(/Notifications go out by/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('links the tenant panels under the plugin they need, the rest under “Other panels”, and no others', async () => {
    const { plugins } = host();
    renderApp('/o/a/admin/plugins', api(), { plugins });
    const demo = within(await screen.findByRole('region', { name: 'demo' }));
    const link = await demo.findByRole('link', { name: 'Demo settings' });
    expect(link.getAttribute('href')).toBe('/o/a/admin/plugins/panels/demo.tenant');
    const other = within(screen.getByRole('region', { name: 'Other panels' }));
    expect(other.getByRole('link', { name: 'Loose settings' }).getAttribute('href')).toBe(
      '/o/a/admin/plugins/panels/loose.tenant',
    );
    expect(screen.queryByRole('link', { name: 'Demo for me' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Demo per workspace' })).toBeNull();
  });

  it('mounts a tenant panel without a workspace, and unmounts it on leaving', async () => {
    const { plugins, mounted } = host();
    renderApp('/o/a/admin/plugins/panels/demo.tenant', api(), { plugins });
    expect(await screen.findByText('Demo panel body')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Demo settings' })).toBeTruthy();
    expect(mounted).toHaveLength(1);
    expect(mounted[0]?.context.workspaceId).toBeUndefined();
    expect(mounted[0]?.context.locale).toBe('en');
    fireEvent.click(screen.getByRole('link', { name: 'Plugins' }));
    await waitFor(() => expect(mounted[0]?.cleaned).toBe(true));
  });

  it('says a panel it doesn’t know isn’t there', async () => {
    const { plugins } = host();
    renderApp('/o/a/admin/plugins/panels/demo.user', api(), { plugins });
    expect(await screen.findByText("There's nothing at this address.")).toBeTruthy();
  });

  it('offers to try again when the plugins can’t be read', async () => {
    let fail = true;
    const fake = api({
      'GET /api/v1/plugins': () => (fail ? new Response('down', { status: 503 }) : json([CSV])),
    });
    renderApp('/o/a/admin/plugins', fake, { plugins: host().plugins });
    await screen.findByRole('button', { name: 'Try again' });
    // The page says it, so the notice over the pages doesn't as well; one button reads both.
    await waitFor(() => expect(screen.queryByText(/names and settings couldn’t be loaded/)).toBeNull());
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('region', { name: 'CSV files' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByText(/names and settings couldn’t be loaded/)).toBeNull();
  });

  it('reads the names again too when asked before their first read has failed', async () => {
    // Their names are read once the plugins' scripts are there: one that takes long keeps them behind the list.
    const { registry } = host().plugins;
    let arrive: (() => void) | undefined;
    const importModule = () =>
      new Promise((resolve) => {
        arrive = () => resolve({ default: { name: 'demo-ui', register: () => undefined } });
      });
    const down = () => new Response('down', { status: 503 });
    const up = () => json([CSV, DEMO]);
    // The scripts' addresses, the list, the list again, the names; then all that is asked for.
    const answers = [up, down, up, down];
    const fake = api({ 'GET /api/v1/plugins': () => (answers.shift() ?? up)() });
    renderApp('/o/a/admin/plugins', fake, { plugins: { registry, importModule } });
    const again = await screen.findByRole('button', { name: 'Try again' });
    expect(arrive).toBeTruthy();
    fireEvent.click(again);
    expect(await screen.findByRole('region', { name: 'csv' })).toBeTruthy();
    expect(answers).toHaveLength(1);
    arrive?.();
    expect(await screen.findByRole('region', { name: 'CSV files' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByText(/names and settings couldn’t be loaded/)).toBeNull();
  });
});
