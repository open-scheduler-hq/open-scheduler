/**
 * "Export CSV" and "Subscribe" beside the title of Equipment's pages with a plan, in their tests: what the calendar or
 * the timeline does with the page's registry as it draws its toolbar, and what the buttons send when they are pressed.
 */
import {
  type ApiClient,
  createTranslator,
  type DialogOptions,
  type Registry,
  type Schemas,
  type ViewContext,
} from '@open-scheduler/core';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, vi } from 'vitest';
import { EQUIPMENT_WORKSPACE } from './equipment';

/** What the calendar or the timeline that shows is asked for its toolbar's buttons with, once it has read its own. */
export function viewContext(over: Partial<ViewContext> = {}): ViewContext {
  const translator = createTranslator('en');
  return {
    workspaceId: EQUIPMENT_WORKSPACE,
    workspace: { name: 'Equipment' } as Schemas['WorkspaceOut'],
    actions: [],
    // A day with more around it on screen, as a view that was scrolled says it.
    range: { start: new Date('2027-03-10T05:00:00Z'), end: new Date('2027-03-12T05:00:00Z') },
    client: {} as ApiClient,
    translator,
    t: (code, params) => translator.t(code, params),
    toast: (message) => expect.fail(message),
    dialog: async () => null,
    reload: async () => undefined,
    ...over,
  };
}

/** As a view does when it draws its toolbar: which of the plugins' buttons are visible in it. */
export function toolbarOf(registry: Registry, context: ViewContext): string[] {
  let shown: string[] = [];
  act(() => {
    const buttons = registry.list('toolbarActions', new Set(['csv', 'ics']));
    shown = buttons.filter((button) => button.visible?.(context) ?? true).map(({ id }) => id);
  });
  return shown;
}

export const besideTitle = () =>
  [...document.querySelectorAll('main [data-page-actions] button')].map((button) => button.textContent);

/** Presses the page's "Subscribe" and "Create" in its dialog: what the dialog says first, and what is sent. */
export async function subscribedIn(registry: Registry) {
  const dialogs: DialogOptions[] = [];
  const sent: unknown[] = [];
  const POST = async (path: string, init: { body: unknown }) => {
    expect(path).toBe('/v1/plugins/ics/feeds');
    sent.push(init.body);
    return { data: { url: 'https://x.example/f.ics', path: '/f.ics' }, response: new Response() };
  };
  const dialog = async (options: DialogOptions) => {
    dialogs.push(options);
    return options.actions.some(({ id }) => id === 'create') ? 'create' : null;
  };
  toolbarOf(registry, viewContext({ client: { POST } as unknown as ApiClient, dialog }));
  fireEvent.click(screen.getByRole('button', { name: 'Subscribe' }));
  await waitFor(() => expect(dialogs).toHaveLength(2));
  expect(dialogs.map(({ title }) => title)).toEqual(['Subscribe in a calendar app', 'Your calendar address']);
  expect(sent).toHaveLength(1);
  const [, name, mine] = [dialogs[0]?.body].flat() as [string, HTMLElement, HTMLElement];
  expect(name.textContent).toContain('Name');
  const onlyMine = mine.querySelector('input')?.checked;
  return { said: [dialogs[0]?.body].flat()[0], onlyMine, sent: sent[0] };
}

/** Presses the page's “Export CSV”, called `name`: what the server is asked for, the resources of the body included. */
export async function exportedIn(registry: Registry, name = 'Export CSV', language: 'en' | 'de' = 'en') {
  const asked: Record<string, unknown>[] = [];
  const POST = async (path: string, init: { params: { query: object }; body: object; parseAs: string }) => {
    expect([path, init.parseAs]).toEqual(['/v1/plugins/csv/bookings', 'blob']);
    asked.push({ ...init.params.query, ...init.body });
    const headers = { 'Content-Disposition': 'attachment; filename="Bookings.csv"' };
    return { data: new Blob(['csv']), response: new Response(null, { headers }) };
  };
  const saved = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:bookings');
  const translator = createTranslator(language, { timeZone: 'Europe/Berlin' });
  const t: ViewContext['t'] = (code, params) => translator.t(code, params);
  toolbarOf(registry, viewContext({ client: { POST } as unknown as ApiClient, translator, t }));
  fireEvent.click(screen.getByRole('button', { name }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect((saved.mock.contexts[0] as HTMLAnchorElement).download).toBe('Bookings.csv');
  saved.mockRestore();
  expect(asked).toHaveLength(1);
  return asked[0];
}
