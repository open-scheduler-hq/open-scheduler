// @vitest-environment happy-dom
import { type ActionContribution, createRegistry, type ViewContext } from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { csvUi } from '../src/builtin/csv-ui';
import { API_BASE, type FakeViewOptions, fakeView, json } from './view-context';

/** A name the header's ASCII `filename` can't hold: the UI takes `filename*`. */
const NAME = 'Lab – bookings 2026-12-14 to 2026-12-20.csv';
const BLOB_URL = 'blob:https://scheduler.example/1';

function csv(headers: Record<string, string> = {}): Response {
  return new Response('﻿Booking ID,Start\r\n', {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="Lab - bookings 2026-12-14 to 2026-12-20.csv"; filename*=UTF-8''${encodeURIComponent(NAME)}`,
      ...headers,
    },
  });
}

function exportAction(): ActionContribution<ViewContext> {
  const registry = createRegistry();
  registry.use(csvUi);
  const [action] = registry.list('toolbarActions', new Set(['csv']));
  if (!action) throw new Error('no csv.export');
  return action;
}

/** Runs "Export CSV" in a view whose server answers `serve`; the requests, toasts and saved files. */
async function exported(options: Partial<FakeViewOptions> = {}) {
  const view = fakeView({ serve: () => csv(), timeZone: 'Europe/Berlin', ...options });
  await exportAction().run(view.ctx);
  return view;
}

function query(request: Request | undefined): Record<string, string> {
  return Object.fromEntries(new URL(request?.url ?? 'about:blank').searchParams);
}

let saved: { name: string; href: string; inDocument: boolean }[];
let revoked: string[];

beforeEach(() => {
  saved = [];
  revoked = [];
  vi.spyOn(URL, 'createObjectURL').mockReturnValue(BLOB_URL);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
    revoked.push(url);
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, href: this.href, inDocument: this.isConnected });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('csvUi', () => {
  it('adds "Export CSV" to the toolbar when the server has the csv plugin', () => {
    const registry = createRegistry();
    registry.use(csvUi);
    expect(registry.list('toolbarActions', new Set())).toEqual([]);
    expect(registry.list('toolbarActions', new Set(['csv']))).toMatchObject([
      { id: 'csv.export', plugin: 'csv-ui', requires: 'csv', label: 'ui.csv.export' },
    ]);
    expect(fakeView({ serve: () => csv() }).ctx.t('ui.csv.export')).toBe('Export CSV');
  });

  it('is offered before the first load and after a failed one: it needs only the workspace id', async () => {
    const view = fakeView({ serve: () => csv() }); // no workspace, no actions
    const action = exportAction();
    expect(action.visible?.(view.ctx) ?? true).toBe(true);
    await action.run(view.ctx);
    expect(saved).toHaveLength(1);
  });

  it('isn’t offered in a view without a range (the approvals inbox, at any date), and exports nothing there', async () => {
    const view = fakeView({ serve: () => csv(), range: null });
    const action = exportAction();
    expect(action.visible?.(view.ctx)).toBe(false);
    await action.run(view.ctx);
    expect(view.requests).toEqual([]);
    expect(saved).toEqual([]);
  });

  it('saves the bookings of the visible range, in the language and zone of the view, under the server’s name', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const { requests, toasts } = await exported();
    const [request] = requests;
    expect(request?.method).toBe('GET');
    expect(request?.url.split('?')[0]).toBe(`${API_BASE}/v1/plugins/csv/bookings`);
    expect(query(request)).toEqual({
      workspace_id: 'w1',
      from: '2026-12-14T00:00:00.000Z',
      to: '2026-12-21T00:00:00.000Z',
      locale: 'en',
      time_zone: 'Europe/Berlin',
    });
    expect(saved).toEqual([{ name: NAME, href: BLOB_URL, inDocument: true }]);
    expect(document.querySelector('a')).toBeNull(); // the link is gone again
    expect(toasts).toEqual([]);
    vi.advanceTimersByTime(60_000);
    expect(revoked).toEqual([BLOB_URL]);
  });

  it('asks for semicolons in German, which German spreadsheets read (and decimal commas, which come with them)', async () => {
    const { requests } = await exported({ locale: 'de' });
    expect(query(requests[0])).toMatchObject({ locale: 'de', delimiter: 'semicolon' });
    expect(query(requests[0])).not.toHaveProperty('decimal');
  });

  it('gives the times in the browser’s zone when the view shows them there', async () => {
    const { requests } = await exported({ timeZone: undefined });
    expect(query(requests[0]).time_zone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('takes the plain file name without a UTF-8 one, and names the file itself without a header', async () => {
    const plain = 'attachment; filename="Lab bookings.csv"';
    await exported({ serve: () => csv({ 'Content-Disposition': plain }) });
    await exported({ serve: () => new Response('x', { headers: { 'Content-Type': 'text/csv' } }) });
    expect(saved.map((file) => file.name)).toEqual(['Lab bookings.csv', 'bookings.csv']);
  });

  it('says why when the server refuses, and saves nothing', async () => {
    const problem = {
      status: 422,
      title: 'Unprocessable Content',
      code: 'csv.too_many_rows',
      detail: 'The file would have more than 50000 rows.',
      params: { max: 50000 },
    };
    const { toasts } = await exported({ serve: () => json(problem, 422) });
    expect(saved).toEqual([]);
    expect(toasts).toEqual([['The file would have more than 50000 rows.', 'error']]);
  });

  it('says the server can’t be reached when the request fails', async () => {
    const { toasts } = await exported({
      serve: () => {
        throw new TypeError('Failed to fetch');
      },
    });
    expect(saved).toEqual([]);
    expect(toasts).toEqual([['The server can’t be reached. Check your connection and try again.', 'error']]);
  });
});
