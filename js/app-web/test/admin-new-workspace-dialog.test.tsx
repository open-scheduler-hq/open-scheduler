/**
 * "New workspace" over the list of workspaces: its address and the ways out of it, its buttons in view, what it asks
 * about, and an AI setup that goes on while the dialog is closed.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminApi, sent, workspaceOut } from './admin';
import { type Handler, json } from './fake-api';
import { opened } from './over-list';
import { renderApp } from './render';
import { ALL_WAYS, expectAsks, expectCloses, expectInFoot } from './ways-out';

const LIST = '/o/a/admin/advanced/workspaces';
const TEAM = workspaceOut('w-team', 'Team');
const MADE = workspaceOut('w-new', 'Rooms');
const LAB = { id: 'equipment.lab', name: 'Lab equipment', description: null, parameters: [], defaults: {} };
const PARAMETERS = [{ key: 'team', label: 'Team name', type: 'text', required: false }];
const DOCUMENT = { format: 'open-scheduler.template/1', workspace: { name: 'Lab' }, bookings: [] };

function api(routes: Record<string, Handler> = {}, items = [TEAM]) {
  return adminApi({
    'GET /api/v1/workspaces': () =>
      json({
        items,
        next_cursor: null,
        actions: Object.fromEntries(items.map((item) => [item.id, ['view', 'admin']])),
      }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(MADE),
    'POST /api/v1/workspaces': () => json(MADE, 201),
    'GET /api/v1/templates': () => json([LAB]),
    'POST /api/v1/templates/describe': () =>
      json({ name: 'Lab', description: null, parameters: PARAMETERS, defaults: {}, preview: null }),
    'GET /api/v1/plugins/ai/status': () => json({ setup: false, booking: false, mcp: false }),
    ...routes,
  });
}

const dialogNow = () => screen.queryByRole('dialog', { name: 'New workspace' });
const button = () => screen.findByRole('link', { name: 'New workspace' });
/** The link in the list's row, also under the dialog, which hides it from a screen reader. */
const listed = async (name: string) =>
  within(await screen.findByRole('table', { name: 'Workspaces', hidden: true })).getByRole('link', {
    name,
    hidden: true,
  });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => window.sessionStorage.clear());

describe('“New workspace” over the list', () => {
  it('opens at its own address, the list drawn under it, and Back closes it', async () => {
    const app = renderApp(LIST, api());
    const row = await listed('Team');
    const opener = await button();
    expect(opener.getAttribute('href')).toBe(`${LIST}/new`);
    opener.focus();
    fireEvent.click(opener);
    await opened('New workspace');
    expect(app.location()).toBe(`${LIST}/new`);
    expect(row.isConnected, 'the same row, not drawn anew').toBe(true);
    app.go(-1);
    await waitFor(() => expect(dialogNow()).toBeNull());
    expect(app.location()).toBe(LIST);
    expect(row.isConnected).toBe(true);
    expect(document.activeElement).toBe(opener);
  });

  it('opened by its address alone, has the list under it, and closes to it', async () => {
    const app = renderApp(`${LIST}/new`, api());
    const dialog = await opened('New workspace');
    expect(await listed('Team')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Workspaces', hidden: true })).toBeTruthy();
    await expectCloses(dialog, '“Cancel”');
    expect(app.location()).toBe(LIST);
  });

  it('opens from the button of an empty list', async () => {
    renderApp(LIST, api({}, []));
    await screen.findByText('You see the workspaces your roles let you view.');
    fireEvent.click(await button());
    expect(await opened('New workspace')).toBeTruthy();
  });

  it('has its buttons in view under what scrolls, “Check” for a template alone', async () => {
    renderApp(`${LIST}/new`, api());
    const dialog = await opened('New workspace');
    expectInFoot(dialog, 'Create workspace', 'Cancel');
    expect(within(dialog).queryByRole('button', { name: 'Check' })).toBeNull();
    const installed = within(dialog).getByLabelText('An installed template') as HTMLInputElement;
    await waitFor(() => expect(installed.disabled).toBe(false));
    for (const start of ['An installed template', 'A template file']) {
      fireEvent.click(within(dialog).getByLabelText(start));
      expectInFoot(dialog, 'Create workspace', 'Check', 'Cancel');
    }
    fireEvent.click(within(dialog).getByLabelText('Empty'));
    expect(within(dialog).queryByRole('button', { name: 'Check' })).toBeNull();
  });

  it.each(ALL_WAYS)('closes by %s at once with only what it filled in itself', async (way) => {
    renderApp(`${LIST}/new`, api());
    const dialog = await opened('New workspace');
    expect((within(dialog).getByLabelText('Time zone') as HTMLSelectElement).value).not.toBe('');
    await expectCloses(dialog, way);
  });

  it('asks before it drops what was entered', async () => {
    renderApp(`${LIST}/new`, api());
    const dialog = await opened('New workspace');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Rooms' } });
    await expectAsks(dialog);
    expect((within(dialog).getByLabelText('Name') as HTMLInputElement).value).toBe('Rooms');
  });

  it('goes on to the workspace it made, from which Back leads to the list and not to the form', async () => {
    const app = renderApp(LIST, api());
    fireEvent.click(await button());
    const dialog = await opened('New workspace');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Rooms' } });
    press('Create workspace');
    expect(await screen.findByText('Workspace Rooms created.')).toBeTruthy();
    expect(app.location()).toBe(`${LIST}/w-new`);
    app.go(-1);
    await button();
    expect(app.location()).toBe(LIST);
    expect(dialogNow()).toBeNull();
  });

  it('makes one however often its button is pressed until the new workspace is there', async () => {
    const fake = api();
    const app = renderApp(`${LIST}/new`, fake);
    const dialog = await opened('New workspace');
    const name = within(dialog).getByLabelText('Name');
    fireEvent.change(name, { target: { value: 'Rooms' } });
    const form = name.closest('form') as HTMLFormElement;
    // Not in `act`: what the press leads to is drawn in the browser's own steps.
    for (let step = 0; step < 400 && form.isConnected; step += 1) {
      form.requestSubmit();
      await (step % 4 ? Promise.resolve() : new Promise((done) => setTimeout(done, 0)));
    }
    await waitFor(() => expect(app.location()).toBe(`${LIST}/w-new`));
    expect(form.isConnected).toBe(false);
    expect(sent(fake.requests, 'POST', '/api/v1/workspaces')).toHaveLength(1);
  });

  it('chooses a start with Enter on it, but makes nothing', async () => {
    const fake = api();
    renderApp(`${LIST}/new`, fake);
    const dialog = await opened('New workspace');
    const installed = within(dialog).getByLabelText('An installed template') as HTMLInputElement;
    await waitFor(() => expect(installed.disabled).toBe(false));
    fireEvent.click(installed);
    installed.focus();
    await userEvent.keyboard('{Enter}');
    expect(sent(fake.requests, 'POST', '/api/v1/templates/apply')).toHaveLength(0);
    expect(installed.checked).toBe(true);
  });

  it('drops a refusal with the start it was about', async () => {
    const refusing = api({
      'POST /api/v1/workspaces': () =>
        json(
          {
            type: 'about:blank',
            title: 'Unprocessable',
            status: 422,
            code: 'validation_failed',
            detail: '',
            params: {},
            errors: [{ path: ['body', 'name'], code: 'field.required', params: {} }],
          },
          422,
        ),
    });
    renderApp(`${LIST}/new`, refusing);
    const dialog = await opened('New workspace');
    press('Create workspace');
    await waitFor(() => expect(within(dialog).getByLabelText('Name').getAttribute('aria-invalid')).toBe('true'));
    fireEvent.click(within(dialog).getByLabelText('A template file'));
    fireEvent.click(within(dialog).getByLabelText('Empty'));
    expect(within(dialog).getByLabelText('Name').getAttribute('aria-invalid')).not.toBe('true');
  });

  it('says once that a workspace was deleted, not again when the dialog over the list closes', async () => {
    let items = [MADE, TEAM];
    const fake = api({
      'GET /api/v1/workspaces': () =>
        json({ items, next_cursor: null, actions: Object.fromEntries(items.map((item) => [item.id, ['admin']])) }),
      'DELETE /api/v1/workspaces/{workspace_id}': () => {
        items = [TEAM];
        return new Response(null, { status: 204 });
      },
    });
    const app = renderApp(`${LIST}/w-new`, fake);
    const open = await screen.findByRole('button', { name: 'Delete this workspace' });
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(open);
    const question = within(await opened('Delete the workspace Rooms?'));
    fireEvent.change(question.getByLabelText('Type the workspace’s name: Rooms'), { target: { value: 'Rooms' } });
    fireEvent.click(question.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Workspace Rooms deleted.'));
    const opener = await button();
    opener.focus();
    fireEvent.click(opener);
    await opened('New workspace');
    app.go(-1);
    await waitFor(() => expect(dialogNow()).toBeNull());
    expect(screen.queryByText('Workspace Rooms deleted.')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

describe('“Describe it” in the dialog', () => {
  const STORED = 'open-scheduler.setup.a.u-alice';
  const setup = (state: string, extra = {}) => ({
    id: 's-1',
    state,
    turn: 1,
    usage: { input_tokens: 0, output_tokens: 0 },
    ...extra,
  });
  const DONE = setup('done', { template: DOCUMENT, summary: 'A lab with three microscopes.', warnings: [] });

  /** `state`: what the setup is at now. */
  function writing(state: { now: object }) {
    return api({
      'GET /api/v1/plugins/ai/status': () => json({ setup: true, booking: false, mcp: false }),
      'POST /api/v1/plugins/ai/setup': () => json({ id: 's-1' }, 202),
      'GET /api/v1/plugins/ai/setup/{setup_id}': () => json(state.now),
      'DELETE /api/v1/plugins/ai/setup/{setup_id}': () => new Response(null, { status: 204 }),
    });
  }
  const read = (fake: ReturnType<typeof api>) => sent(fake.requests, 'GET', '/api/v1/plugins/ai/setup/s-1').length;
  const deleted = (fake: ReturnType<typeof api>) =>
    sent(fake.requests, 'DELETE', '/api/v1/plugins/ai/setup/s-1').length;

  /** Opens it from the list, and has the AI write. */
  async function started(fake: ReturnType<typeof api>) {
    const app = renderApp(LIST, fake);
    fireEvent.click(await button());
    const dialog = await opened('New workspace');
    fireEvent.click(await within(dialog).findByLabelText('Describe it'));
    fireEvent.change(within(dialog).getByLabelText('Describe what to schedule'), { target: { value: 'A lab' } });
    const write = within(dialog).getByRole('button', { name: 'Write it' });
    write.focus();
    fireEvent.click(write);
    await within(dialog).findByText('Waiting for the AI…');
    return { app, dialog };
  }

  it('asks before it drops a description that isn’t sent', async () => {
    renderApp(`${LIST}/new`, writing({ now: DONE }));
    const dialog = await opened('New workspace');
    fireEvent.click(await within(dialog).findByLabelText('Describe it'));
    fireEvent.change(within(dialog).getByLabelText('Describe what to schedule'), { target: { value: 'A lab' } });
    expectInFoot(dialog, 'Write it', 'Cancel');
    expect(within(dialog).queryByRole('button', { name: 'Create workspace' })).toBeNull();
    await expectAsks(dialog);
  });

  it('takes the focus from its button in the foot to what the AI is doing', async () => {
    const { dialog } = await started(writing({ now: setup('writing') }));
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('status')));
  });

  it.each(ALL_WAYS.filter((way) => way !== '“Cancel”'))(
    'closes by %s while the AI writes without a question, reads no more, and shows it when opened again',
    async (way) => {
      const state = { now: setup('writing') };
      const fake = writing(state);
      const { app, dialog } = await started(fake);
      expectInFoot(dialog, 'Close');
      for (const name of ['Write it', 'Create workspace']) {
        expect(within(dialog).queryByRole('button', { name })).toBeNull();
      }
      if (way === 'Escape') await expectCloses(dialog, way);
      else {
        fireEvent.click(within(dialog).getByText('Close', { selector: 'button' }));
        await waitFor(() => expect(dialogNow()).toBeNull());
      }
      expect(app.location()).toBe(LIST);
      expect(deleted(fake), 'the setup is paid for: it stays').toBe(0);
      expect(window.sessionStorage.getItem(STORED)).toContain('s-1');
      const before = read(fake);
      await act(() => new Promise((done) => setTimeout(done, 2100)));
      expect(read(fake)).toBe(before);
      state.now = DONE;
      fireEvent.click(await button());
      const again = await opened('New workspace');
      expect(await within(again).findByText('A lab with three microscopes.')).toBeTruthy();
      expect((within(again).getByLabelText('Describe it') as HTMLInputElement).checked).toBe(true);
      expectInFoot(again, 'Create workspace', 'Check', 'Cancel');
      // Closed without a question, it is there the next time too, until it is made or written anew.
      await expectCloses(again, 'Escape');
      expect(deleted(fake)).toBe(0);
      expect(window.sessionStorage.getItem(STORED)).toContain('s-1');
    },
  );

  it('has the focus on the choice of the setup it shows again', async () => {
    window.sessionStorage.setItem(
      STORED,
      JSON.stringify({ id: 's-1', description: 'A lab', locale: 'en', samples: false }),
    );
    renderApp(`${LIST}/new`, writing({ now: setup('writing') }));
    const dialog = await opened('New workspace');
    const choice = (await within(dialog).findByLabelText('Describe it')) as HTMLInputElement;
    await waitFor(() => expect(choice.checked).toBe(true));
    await waitFor(() => expect(document.activeElement).toBe(choice));
  });

  it('asks about what was entered for the template it wrote', async () => {
    window.sessionStorage.setItem(
      STORED,
      JSON.stringify({ id: 's-1', description: 'A lab', locale: 'en', samples: false }),
    );
    renderApp(`${LIST}/new`, writing({ now: DONE }));
    const dialog = await opened('New workspace');
    fireEvent.change(await within(dialog).findByLabelText('Team name'), { target: { value: 'Ops' } });
    await expectAsks(dialog);
  });

  it('“Stop writing” ends the setup, and the description is back, to be asked about', async () => {
    const fake = writing({ now: setup('writing') });
    const { dialog } = await started(fake);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop writing' }));
    const description = await within(dialog).findByLabelText('Describe what to schedule');
    expect((description as HTMLTextAreaElement).value).toBe('A lab');
    await waitFor(() => expect(deleted(fake)).toBe(1));
    expectInFoot(dialog, 'Write it', 'Cancel');
    await expectAsks(dialog);
  });
});
