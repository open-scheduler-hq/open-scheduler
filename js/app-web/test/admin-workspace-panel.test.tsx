/**
 * A workspace's settings panels: a plugin's workspace panel mounts with the
 * workspace's id and unmounts on leaving; one nobody adds is the not-found page; a failed plugins read offers a retry.
 */
import { createRegistry, type SettingsPanelContext, type SettingsPanelContribution } from '@open-scheduler/core';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { adminApi, workspaceOut } from './admin';
import { type Handler, json } from './fake-api';
import { renderApp } from './render';

const LAB = workspaceOut('w-lab', 'Lab');
const BASE = '/o/a/admin/advanced/workspaces/w-lab';

function host() {
  const mounted: { context: SettingsPanelContext; cleaned: boolean }[] = [];
  const registry = createRegistry();
  registry.add('settingsPanels', {
    id: 'demo.space',
    plugin: 'demo-ui',
    scope: 'workspace',
    title: 'Demo per workspace',
    mount(element: HTMLElement, context: SettingsPanelContext) {
      element.textContent = 'Workspace panel body';
      const record = { context, cleaned: false };
      mounted.push(record);
      return () => {
        record.cleaned = true;
      };
    },
  } as SettingsPanelContribution);
  return { plugins: { registry }, mounted };
}

function api(routes: Record<string, Handler> = {}) {
  return adminApi({
    'GET /api/v1/me': () => json({ user: { id: 'u-alice', groups: [] }, tenant_admin: true }),
    'GET /api/v1/workspaces': () => json({ items: [LAB], next_cursor: null, actions: { 'w-lab': ['admin'] } }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(LAB),
    'GET /api/v1/plugins': () => json([]),
    ...routes,
  });
}

describe('a workspace’s settings panel', () => {
  it('mounts with the workspace’s id, and unmounts on leaving', async () => {
    const { plugins, mounted } = host();
    renderApp(`${BASE}/panels/demo.space`, api(), { plugins });
    expect(await screen.findByText('Workspace panel body')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Demo per workspace' })).toBeTruthy();
    expect(mounted).toHaveLength(1);
    expect(mounted[0]?.context.workspaceId).toBe('w-lab');
    fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
    await waitFor(() => expect(mounted[0]?.cleaned).toBe(true));
  });

  it('is headed "Settings" until it is there, and then leaves the focus where the reader took it', async () => {
    let answer: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const fake = api({ 'GET /api/v1/plugins': () => slow.then(() => json([])) });
    renderApp(`${BASE}/panels/demo.space`, fake, { plugins: host().plugins });
    const heading = await screen.findByRole('heading', { level: 1, name: 'Settings' });
    // A moment after it is drawn it has the focus: the reader takes it from there.
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getAllByRole('heading', { name: 'Lab' })).toHaveLength(1);
    const tree = screen.getByRole('link', { name: 'Tree' });
    tree.focus();
    answer();
    expect(await screen.findByText('Workspace panel body')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Demo per workspace' })).toBeTruthy();
    expect(document.activeElement).toBe(tree);
  });

  it('says a panel nobody adds isn’t there', async () => {
    renderApp(`${BASE}/panels/demo.nothing`, api(), { plugins: host().plugins });
    expect(await screen.findByText("There's nothing at this address.")).toBeTruthy();
  });

  it('offers to try again when the plugins can’t be read', async () => {
    let fail = true;
    const { plugins } = host();
    const fake = api({ 'GET /api/v1/plugins': () => (fail ? new Response('down', { status: 503 }) : json([])) });
    renderApp(`${BASE}/panels/demo.space`, fake, { plugins });
    // The page's own: until the workspace is read, the notice over all pages offers it, and goes then.
    await screen.findByText('The plugins’ settings couldn’t be loaded.');
    // The workspace's name is over its sections already.
    expect(screen.getAllByRole('heading', { name: 'Lab' })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    fail = false;
    const again = screen.getByRole('button', { name: 'Try again' });
    again.focus();
    fireEvent.click(again);
    expect(await screen.findByText('Workspace panel body')).toBeTruthy();
    // The button is gone: the page's heading has the focus.
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Demo per workspace' }));
  });
});
