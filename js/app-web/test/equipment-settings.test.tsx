/**
 * Equipment's Settings (M10 spec §6.2, §6.3): the opening hours with their public holidays and closed days in one
 * save, where a closing time before the opening is said at its field and nothing is sent, and days with other hours
 * set in Advanced are listed and kept (review focus 5); the sites, the tree's top groups, added, renamed, ordered and
 * removed when empty; the categories' links; on a phone; without the engine's words.
 */

import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { components } from '../src/api/products-schema';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import { NARROW_PX } from '../src/shell/narrow';
import { sent } from './admin';
import { mouse, setDay } from './controls';
import { EQUIPMENT_WORKSPACE } from './equipment';
import { ADMIN_NODES, adminWorld, pageText } from './equipment-admin';
import { type Handler, json, refused } from './fake-api';
import { mediaOf } from './pointer';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

type Hours = components['schemas']['ProductHoursOut'];
type NodeOut = Schemas['NodeOut'];

const EIGHT_TO_SIX = [{ start: '08:00', end: '18:00' }];
const NEW_YEARS_EVE = {
  start_date: '2026-12-31',
  end_date: '2026-12-31',
  hours: [{ start: '08:00', end: '12:00' }],
  name: 'New Year’s Eve',
  day_value: 1,
};
const SUMMER = { start_date: '2026-08-03', end_date: '2026-08-14', hours: [], name: 'Summer break', day_value: 1 };
const HOURS: Hours = {
  calendar_id: 'c-hours',
  weeks: [
    {
      from: null,
      days: { mon: EIGHT_TO_SIX, tue: EIGHT_TO_SIX, wed: EIGHT_TO_SIX, thu: EIGHT_TO_SIX, fri: EIGHT_TO_SIX },
    },
  ],
  holidays: [{ country: 'DE', subdivision: 'BY', categories: ['public'], observed: true }],
  exceptions: [NEW_YEARS_EVE, SUMMER],
};
const HOURS_PATH = '/api/v1/plugins/products/equipment/hours';

/** Equipment for an admin, whose opening hours and tree change as they are written. */
function world(options: { language?: 'en' | 'de'; more?: Record<string, Handler> } = {}) {
  let hours = HOURS;
  let nodes: NodeOut[] = [...ADMIN_NODES];
  return adminWorld({
    language: options.language,
    more: {
      'GET /api/v1/plugins/products/equipment/hours': () => json(hours),
      'PUT /api/v1/plugins/products/equipment/hours': (request) => {
        hours = { ...hours, ...(request.body as Partial<Hours>) };
        return json(hours);
      },
      'GET /api/v1/holidays/countries': () => json([{ code: 'DE' }, { code: 'AT' }]),
      'GET /api/v1/holidays/countries/{code}': (request) =>
        json({
          code: request.params.code,
          categories: ['public'],
          languages: [],
          regions: [{ code: 'BY', name: 'Bayern' }],
        }),
      'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(nodes),
      'POST /api/v1/workspaces/{workspace_id}/nodes': (request) => {
        const body = request.body as { label: string; parent_id: string | null };
        const made: NodeOut = {
          id: 'n-new',
          workspace_id: EQUIPMENT_WORKSPACE,
          parent_id: body.parent_id,
          resource_id: null,
          label: body.label,
          position: nodes.filter((node) => node.parent_id === body.parent_id).length,
        };
        nodes = [...nodes, made];
        return json(made, 201);
      },
      // As the library: a position is the index among the other entries of the parent, which are numbered again.
      'PATCH /api/v1/nodes/{node_id}': (request) => {
        const moved = { ...(nodes.find((node) => node.id === request.params.node_id) as NodeOut) };
        Object.assign(moved, request.body);
        if ((request.body as { position?: number }).position !== undefined) {
          const siblings = nodes
            .filter((node) => node.parent_id === moved.parent_id && node.id !== moved.id)
            .sort((a, b) => a.position - b.position);
          siblings.splice(moved.position, 0, moved);
          const at = new Map(siblings.map((node, index) => [node.id, index]));
          nodes = nodes
            .map((node) => (node.id === moved.id ? moved : node))
            .map((node) => ({
              ...node,
              position: at.get(node.id) ?? node.position,
            }));
        } else {
          nodes = nodes.map((node) => (node.id === moved.id ? moved : node));
        }
        return json(moved);
      },
      'DELETE /api/v1/plugins/products/equipment/groups/{node_id}': (request) => {
        const entries = nodes.filter((node) => node.parent_id === request.params.node_id).length;
        if (entries > 0) return refused(409, 'products.group_not_empty', { params: { entries } });
        nodes = nodes.filter((node) => node.id !== request.params.node_id);
        return new Response(null, { status: 204 });
      },
      ...options.more,
    },
  });
}

const loaded = () => waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
const section = async (name: string) =>
  within((await screen.findByRole('heading', { level: 2, name })).closest('section') as HTMLElement);
const group = (part: ReturnType<typeof within>, name: string) => within(part.getByRole('group', { name }));
const writes = (api: ReturnType<typeof world>) => api.requests.filter((request) => request.method !== 'GET');
const describedBy = (element: HTMLElement) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');

async function openSettings(api = world()) {
  const view = renderApp('/o/a/equipment/settings', api);
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  await loaded();
  return { api, view };
}

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('the opening hours', () => {
  it.each([
    { language: 'en', name: 'Opening hours', sunday: 'Sunday', closed: 'Closed.', dayOff: 'Day off.' },
    { language: 'de', name: 'Öffnungszeiten', sunday: 'Sonntag', closed: 'Geschlossen.', dayOff: 'Arbeitsfrei.' },
  ] as const)('say that a day without hours is closed, not a day off ($language)', async (words) => {
    renderApp('/o/a/equipment/settings', world({ language: words.language }));
    const hours = await section(words.name);
    await loaded();
    expect(group(hours, words.sunday).getByText(words.closed)).toBeTruthy();
    expect(hours.getAllByText(words.closed)).toHaveLength(2); // Saturday too
    expect(document.body.textContent).not.toContain(words.dayOff);
  });

  it('saves the weeks, the public holidays and the closed days in one write: Dec 24 as a closed day', async () => {
    const { api } = await openSettings();
    const hours = await section('Opening hours');
    fireEvent.click(hours.getByRole('button', { name: 'Add a closed day' }));
    const added = group(hours, 'Closed day 2');
    fireEvent.change(added.getByLabelText('First day'), { target: { value: '2026-12-24' } });
    fireEvent.change(added.getByLabelText('Name'), { target: { value: 'Christmas Eve' } });
    fireEvent.click(hours.getByRole('button', { name: 'Save' }));
    expect(await hours.findByText('Saved.')).toBeTruthy();
    expect(writes(api).map((request) => [request.method, request.path])).toEqual([['PUT', HOURS_PATH]]);
    expect(writes(api)[0]?.body).toEqual({
      weeks: HOURS.weeks,
      holidays: HOURS.holidays,
      exceptions: [
        { start_date: '2026-08-03', end_date: '2026-08-14', name: 'Summer break', hours: [], day_value: 1 },
        { start_date: '2026-12-24', end_date: '2026-12-24', name: 'Christmas Eve', hours: [] },
        NEW_YEARS_EVE,
      ],
    });
  });

  it('with a mouse, takes a closed day typed key by key, and leaves the other days as they are', async () => {
    mouse();
    const { api } = await openSettings();
    const hours = await section('Opening hours');
    fireEvent.click(hours.getByRole('button', { name: 'Add a closed day' }));
    const added = group(hours, 'Closed day 2');
    await setDay(added.getByLabelText('First day'), '2027-01-04');
    await setDay(added.getByLabelText('Last day'), '2027-01-05');
    fireEvent.change(added.getByLabelText('Name'), { target: { value: 'Stocktaking' } });
    fireEvent.click(hours.getByRole('button', { name: 'Save' }));
    expect(await hours.findByText('Saved.')).toBeTruthy();
    expect(writes(api).map((request) => request.body)).toEqual([
      {
        weeks: HOURS.weeks,
        holidays: HOURS.holidays,
        exceptions: [
          SUMMER,
          { start_date: '2027-01-04', end_date: '2027-01-05', name: 'Stocktaking', hours: [] },
          NEW_YEARS_EVE,
        ],
      },
    ]);
  });

  it('takes back what was just saved, before it is read again', async () => {
    const { api } = await openSettings();
    api.route('GET /api/v1/plugins/products/equipment/hours', () => new Promise<Response>(() => undefined));
    const hours = await section('Opening hours');
    const close = (time: string) => {
      fireEvent.change(group(hours, 'Monday').getByLabelText('End'), { target: { value: time } });
      fireEvent.click(hours.getByRole('button', { name: 'Save' }));
    };
    close('17:00');
    expect(await hours.findByText('Saved.')).toBeTruthy();
    close('18:00');
    await waitFor(() => expect(writes(api)).toHaveLength(2));
    expect(writes(api).map((request) => (request.body as Hours).weeks[0]?.days?.mon)).toEqual([
      [{ start: '08:00', end: '17:00' }],
      EIGHT_TO_SIX,
    ]);
  });

  it('says a closing time before the opening at its field, and saves nothing (review focus 5)', async () => {
    const { api } = await openSettings();
    const hours = await section('Opening hours');
    const end = group(hours, 'Monday').getByLabelText('End') as HTMLInputElement;
    fireEvent.change(end, { target: { value: '07:00' } });
    fireEvent.click(hours.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(end.getAttribute('aria-invalid')).toBe('true'));
    expect(describedBy(end)).toContain('The closing time must be after the opening time.');
    expect(writes(api)).toEqual([]);
  });

  it('says a last closed day before the first at its field', async () => {
    const { api } = await openSettings();
    const hours = await section('Opening hours');
    const summer = group(hours, 'Closed day 1');
    const last = summer.getByLabelText('Last day') as HTMLInputElement;
    fireEvent.change(last, { target: { value: '2026-08-01' } });
    fireEvent.click(hours.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(last.getAttribute('aria-invalid')).toBe('true'));
    expect(describedBy(last)).toContain('The last day can’t be before the first.');
    expect(writes(api)).toEqual([]);
  });

  it('lists days with other hours read-only, and keeps them', async () => {
    await openSettings();
    const hours = await section('Opening hours');
    const other = hours.getByRole('list', { name: 'Days with other hours' });
    expect(within(other).getByText(/New Year’s Eve/).textContent).toMatch(/Dec 31, 2026.*08:00.*12:00/);
    expect(hours.queryByDisplayValue('New Year’s Eve')).toBeNull();
    expect(hours.getByDisplayValue('Summer break')).toBeTruthy();
  });

  it('says nothing changed without sending', async () => {
    const { api } = await openSettings();
    const hours = await section('Opening hours');
    fireEvent.click(hours.getByRole('button', { name: 'Save' }));
    expect(await hours.findByText('Nothing changed.')).toBeTruthy();
    expect(writes(api)).toEqual([]);
  });

  it('puts the server’s refusal at its field', async () => {
    const api = world({
      more: {
        'PUT /api/v1/plugins/products/equipment/hours': () =>
          refused(422, 'validation_failed', {
            errors: [
              { code: 'value.invalid', path: ['body', 'exceptions', 0, 'name'], params: { reason: 'nul_character' } },
            ],
          }),
      },
    });
    await openSettings(api);
    const hours = await section('Opening hours');
    const name = group(hours, 'Closed day 1').getByLabelText('Name') as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'Summer' } });
    fireEvent.click(hours.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(name.getAttribute('aria-invalid')).toBe('true'));
    expect(describedBy(name)).toContain('The text contains a character that can’t be stored.');
  });
});

describe('the sites', () => {
  const siteNames = (sites: ReturnType<typeof within>) =>
    sites.getAllByText(/./, { selector: '[data-name]' }).map((item: HTMLElement) => item.textContent);
  const rowOf = (sites: ReturnType<typeof within>, name: string) =>
    within(sites.getByText(name, { selector: '[data-name]' }).closest('li') as HTMLElement);
  /** The section, and `press` for one of the site's actions, once they are open. */
  const site = async (name: string) => {
    const sites = await section('Sites');
    const button = rowOf(sites, name).getByRole('button', { name: `Actions for ${name}` });
    if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button);
    const action = (label: string) => rowOf(sites, name).getByRole('button', { name: label });
    return { sites, action, press: (label: string) => fireEvent.click(action(label)) };
  };

  const adding = async () => {
    fireEvent.click((await section('Sites')).getByRole('button', { name: 'Add a site' }));
    return within(await screen.findByRole('dialog', { name: 'Add a site' }));
  };

  it('lists the tree’s top groups in its order, not its items', async () => {
    await openSettings();
    const sites = await section('Sites');
    expect(siteNames(sites)).toEqual(['Main', 'North']);
  });

  it('adds one at the top level', async () => {
    const { api } = await openSettings();
    const sites = await section('Sites');
    const form = await adding();
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'South' } });
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    expect(await sites.findByText('Added South.')).toBeTruthy();
    expect(writes(api).map((request) => [request.method, request.path, request.body])).toEqual([
      ['POST', `/api/v1/workspaces/${EQUIPMENT_WORKSPACE}/nodes`, { label: 'South', parent_id: null }],
    ]);
    await waitFor(() => expect(sites.getByText('South', { selector: '[data-name]' })).toBeTruthy());
    // The focus is on the new site's line.
    const line = rowOf(sites, 'South').getByRole('button', { name: 'Actions for South' });
    await waitFor(() => expect(document.activeElement).toBe(line));
  });

  it('wants a name', async () => {
    const { api } = await openSettings();
    const form = await adding();
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(form.getByLabelText('Name').getAttribute('aria-invalid')).toBe('true'));
    expect(writes(api)).toEqual([]);
  });

  it('renames one', async () => {
    const { api } = await openSettings();
    const { sites, press } = await site('North');
    press('Rename');
    const form = within(await screen.findByRole('dialog', { name: 'Rename North' }));
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'North campus' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    expect(await sites.findByText('Renamed to North campus.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/nodes/n-north').map((request) => request.body)).toEqual([
      { label: 'North campus' },
    ]);
  });

  it('orders them among themselves: an item at the top level is passed over', async () => {
    const { api } = await openSettings();
    const north = await site('North');
    // Room Ada, an item, comes after North at the top level: North is the last site.
    expect((north.action('Move down') as HTMLButtonElement).disabled).toBe(true);
    north.press('Move up');
    expect(await north.sites.findByText('Moved North.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/nodes/n-north').map((request) => request.body)).toEqual([
      { parent_id: null, position: 0 },
    ]);
    await waitFor(() => expect(siteNames(north.sites)).toEqual(['North', 'Main']));
  });

  it('moves one two places with its actions opened once, and the focus goes with it', async () => {
    const { api } = await openSettings();
    const sites = await section('Sites');
    const form = await adding();
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'South' } });
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(siteNames(sites)).toEqual(['Main', 'North', 'South']));
    const south = await site('South');
    south.action('Move up').focus();
    south.press('Move up');
    await waitFor(() => expect(siteNames(sites)).toEqual(['Main', 'South', 'North']));
    await waitFor(() => expect(document.activeElement).toBe(south.action('Move up')));
    south.press('Move up');
    await waitFor(() => expect(siteNames(sites)).toEqual(['South', 'Main', 'North']));
    // It's the first now: the way back takes the focus, as "Move up" is off.
    await waitFor(() => expect(document.activeElement).toBe(south.action('Move down')));
    expect(sent(api.requests, 'PATCH', '/api/v1/nodes/n-new')).toHaveLength(2);
  });

  it('goes back from a rename to the action that asked for it', async () => {
    const { api } = await openSettings();
    const { action, press } = await site('North');
    action('Rename').focus();
    press('Rename');
    const form = within(await screen.findByRole('dialog', { name: 'Rename North' }));
    await waitFor(() => expect(document.activeElement).toBe(form.getByLabelText('Name')));
    fireEvent.click(form.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(action('Rename'));
    expect(writes(api)).toEqual([]);
  });

  it('moves a site down past an item between it and the next site', async () => {
    const nodes: NodeOut[] = [
      { id: 'n-a', workspace_id: EQUIPMENT_WORKSPACE, parent_id: null, resource_id: null, label: 'A', position: 0 },
      {
        id: 'n-ada',
        workspace_id: EQUIPMENT_WORKSPACE,
        parent_id: null,
        resource_id: 'r-ada',
        label: null,
        position: 1,
      },
      { id: 'n-b', workspace_id: EQUIPMENT_WORKSPACE, parent_id: null, resource_id: null, label: 'B', position: 2 },
    ];
    const { api } = await openSettings(
      world({ more: { 'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(nodes) } }),
    );
    (await site('A')).press('Move down');
    await waitFor(() => expect(sent(api.requests, 'PATCH', '/api/v1/nodes/n-a')).toHaveLength(1));
    // Among Room Ada and B (without A itself), after B.
    expect(sent(api.requests, 'PATCH', '/api/v1/nodes/n-a')[0]?.body).toEqual({ parent_id: null, position: 2 });
  });

  it('removes an empty one, and says how many entries keep another', async () => {
    const { api } = await openSettings();
    const main = await site('Main');
    main.press('Remove');
    main.press('Remove the site');
    expect(await main.sites.findByText('2 entries are still in this group: move or remove them first.')).toBeTruthy();
    const north = await site('North');
    north.press('Remove');
    north.press('Remove the site');
    expect(await north.sites.findByText('One entry is still in this group: move or remove them first.')).toBeTruthy();
    expect(sent(api.requests, 'DELETE', '/api/v1/plugins/products/equipment/groups/n-north')).toHaveLength(1);
  });

  it('removes a site with nothing in it', async () => {
    const empty: NodeOut = {
      id: 'n-south',
      workspace_id: EQUIPMENT_WORKSPACE,
      parent_id: null,
      resource_id: null,
      label: 'South',
      position: 3,
    };
    let nodes = [...ADMIN_NODES, empty];
    const api = world({
      more: {
        'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(nodes),
        'DELETE /api/v1/plugins/products/equipment/groups/{node_id}': () => {
          nodes = nodes.filter((node) => node.id !== 'n-south');
          return new Response(null, { status: 204 });
        },
      },
    });
    await openSettings(api);
    const south = await site('South');
    south.press('Remove');
    south.press('Remove the site');
    expect(await south.sites.findByText('Removed South.')).toBeTruthy();
    await waitFor(() => expect(south.sites.queryByText('South', { selector: '[data-name]' })).toBeNull());
  });
});

describe('the categories', () => {
  it('link to each one’s rules and opening hours', async () => {
    const { view } = await openSettings();
    const categories = await section('Categories');
    // Each row shows that it opens.
    for (const link of categories.getAllByRole('link')) expect(link.querySelector('svg')).toBeTruthy();
    fireEvent.click(categories.getByRole('link', { name: 'Meeting rooms' }));
    await waitFor(() => expect(view.location()).toBe('/o/a/equipment/settings?category=rt-room'));
  });
});

describe('on a phone', () => {
  it('folds each site’s actions and lets a site’s line and a closed day’s fields wrap', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      mediaOf((query) => query.includes(`max-width: ${NARROW_PX - 0.02}px`)),
    );
    await openSettings();
    const sites = await section('Sites');
    expect(sites.getByRole('button', { name: 'Actions for Main' }).getAttribute('aria-expanded')).toBe('false');
    const line = getComputedStyle(sites.getByText('Main', { selector: '[data-name]' }).closest('li') as HTMLElement);
    expect([line.display, line.flexFlow]).toEqual(['flex', 'row wrap']);
    const days = group(await section('Opening hours'), 'Closed day 1').getByLabelText('First day');
    const fields = getComputedStyle(days.closest('[data-closed-day]') as HTMLElement);
    expect([fields.display, fields.flexWrap]).toEqual(['flex', 'wrap']);
  });
});

describe('the words', () => {
  it.each(['en', 'de'] as const)('are Equipment’s, never the engine’s (%s)', async (language) => {
    renderApp('/o/a/equipment/settings', world({ language }));
    await screen.findByRole('heading', { level: 2, name: language === 'en' ? 'Sites' : 'Standorte' });
    await loaded();
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
  });
});
