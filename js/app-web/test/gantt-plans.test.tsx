/**
 * Gantt plans' Plans (M12 spec §5.1, §5.2): the list with each plan's owner, dates and progress, searched and with the
 * archived ones on their own; New plan and a plan's own fields in a dialog over it; in both languages, and for somebody
 * who may neither make nor manage one.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { choose, mouse, setDay } from './controls';
import { refused } from './fake-api';
import { type GanttWorld, ganttWorld, planOut, taskId } from './gantt';
import { renderApp } from './render';

// A plan opens on its chart, whose script isn't for a page that is none.
vi.mock('@open-scheduler/elements/gantt', () => {
  if (!customElements.get('os-gantt')) customElements.define('os-gantt', class extends HTMLElement {});
  return {};
});

const PLANS = '/o/a/gantt';
const ZONE = process.env.TZ;

afterEach(() => {
  process.env.TZ = ZONE;
});

const WEBSITE = planOut({ next_milestone: { id: taskId(1), name: 'Go live', date: '2027-03-09' }, late: 2 });
const LAUNCH = planOut({
  id: taskId(801),
  name: 'Launch night',
  unit: 'time',
  time_zone: 'Asia/Tokyo',
  start: '2027-03-31T16:00:00Z',
  end: '2027-04-01T15:00:00Z',
  last_day: null,
  progress: 0,
  access: 'restricted',
  own_role: 'viewer',
  owner_name: null,
  next_milestone: { id: taskId(2), name: 'Doors', date: '2027-03-31T18:30:00Z' },
});
const OLD = planOut({ id: taskId(802), name: 'Old move', archived: true, start: null, end: null, last_day: null });

const row = (id: string) => document.querySelector<HTMLElement>(`tr[data-row="${id}"]`);
const cell = (id: string, label: string) =>
  row(id)
    ?.querySelector(`td[data-label="${label}"]`)
    ?.textContent?.replace(/\u2009/g, ' ') ?? null;
const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(input(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const loaded = () => waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());

async function open(options: GanttWorld = {}, query = '') {
  mouse();
  const api = ganttWorld({ plans: [WEBSITE, LAUNCH, OLD].map((plan) => ({ ...plan })), ...options });
  const view = renderApp(`${PLANS}${query}`, api);
  await screen.findByRole('heading', { level: 1, name: options.language === 'de' ? 'Pläne' : 'Plans' });
  await loaded();
  return { api, ...view };
}

const sent = (api: ReturnType<typeof ganttWorld>, method: string) =>
  api.requests.filter((request) => request.method === method);

describe('the list', () => {
  it('shows each plan with its owner, dates and progress; a time plan’s days are its own zone’s', async () => {
    process.env.TZ = 'America/Lima';
    await open();
    expect(screen.getByRole('link', { name: 'New website' }).getAttribute('href')).toBe(`${PLANS}?plan=${WEBSITE.id}`);
    expect(cell(WEBSITE.id, 'Owner')).toBe('Alice');
    expect(cell(WEBSITE.id, 'Dates')).toBe('Mar 1 – 9, 2027');
    expect(cell(WEBSITE.id, 'Progress')).toBe('40% 2 late');
    expect(cell(WEBSITE.id, 'Next milestone')).toBe('Go live Mar 9, 2027');
    expect(cell(LAUNCH.id, 'Next milestone')).toMatch(/^Doors Apr 1, 2027, 3:30\sAM$/);
    // 16:00 UTC is 1 April in Tokyo, and its end, midnight there, isn't a day of it.
    expect(cell(LAUNCH.id, 'Dates')).toBe('Apr 1, 2027');
    expect(cell(LAUNCH.id, 'Owner')).toBe('Unknown');
    expect(cell(LAUNCH.id, 'Name')).toContain('Restricted');
    expect(row(OLD.id)).toBeNull();
    // Only a plan's managers change it.
    expect(screen.getByRole('button', { name: 'Edit New website' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit Launch night' })).toBeNull();
  });

  it('is searched by name, and shows the archived plans on their own', async () => {
    const { api } = await open();
    type('Search plans', 'launch');
    await waitFor(() => expect(row(LAUNCH.id) && !row(WEBSITE.id)).toBe(true));
    type('Search plans', 'nothing of the kind');
    expect(await screen.findByText('No plan was found.')).toBeTruthy();
    type('Search plans', '');
    await waitFor(() => expect(row(WEBSITE.id)).toBeTruthy());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Archived plans' }));
    await waitFor(() => expect(row(OLD.id)).toBeTruthy());
    expect(row(WEBSITE.id)).toBeNull();
    expect(cell(OLD.id, 'Dates')).toBe('No dates yet');
    expect(sent(api, 'GET').some((request) => request.query.get('archived') === 'true')).toBe(true);
  });

  it('offers somebody who may not make plans neither New plan nor its form', async () => {
    await open({ make: false, plans: [] });
    expect(screen.getByText('There are no plans yet.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'New plan' })).toBeNull();
  });

  it('says so in the form when its address is opened all the same', async () => {
    await open({ make: false }, '?plan=new');
    expect(screen.getByText('Only planners can add plans.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add plan' })).toBeNull();
  });

  it('speaks German, and says none of the engine’s words', async () => {
    await open({ language: 'de' });
    expect(cell(WEBSITE.id, 'Verantwortlich')).toBe('Alice');
    expect(cell(WEBSITE.id, 'Fortschritt')).toMatch(/^40\s% 2 verspätet$/);
    expect(screen.getByRole('link', { name: 'Neuer Plan' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Arbeitsbereich|Ressourcentyp|Buchungsart|app\.gantt/);
  });
});

describe('New plan', () => {
  const form = () => open({ plans: [] }, '?plan=new');

  it('asks for a name before anything is sent', async () => {
    const { api } = await form();
    press('Add plan');
    expect(await screen.findByText('Enter a name.')).toBeTruthy();
    expect(sent(api, 'POST')).toHaveLength(0);
  });

  it('makes a plan of days from today, for everyone, and leads to it', async () => {
    const { api } = await form();
    type('Name', 'Move');
    press('Add plan');
    await screen.findByRole('link', { name: 'All plans' });
    expect(sent(api, 'POST')[0]?.body).toMatchObject({
      name: 'Move',
      unit: 'day',
      direction: 'forward',
      start: '2027-03-10',
      access: 'open',
    });
  });

  it('plans back from a last day: the server gets the day after it', async () => {
    const { api } = await form();
    type('Name', 'Fair');
    await choose(screen.getByLabelText(/^Planned/), 'Back from its end');
    await choose(screen.getByLabelText(/^Who may see it/), 'Only the people listed in the plan');
    press('Add plan');
    expect(await screen.findByText('Enter when it has to be finished.')).toBeTruthy();
    await setDay(screen.getByLabelText(/^Last day/), '2027-05-31');
    press('Add plan');
    await screen.findByRole('link', { name: 'All plans' });
    const body = sent(api, 'POST')[0]?.body;
    expect(body).toMatchObject({ direction: 'backward', end: '2027-06-01', access: 'restricted' });
    expect(body).not.toHaveProperty('start');
  });

  it('starts a plan of times at a time of the organization’s zone', async () => {
    process.env.TZ = 'America/Lima';
    const { api } = await form();
    type('Name', 'Shutdown');
    await choose(screen.getByLabelText(/^Counted in/), 'Times of day');
    press('Add plan');
    await screen.findByRole('link', { name: 'All plans' });
    // 09:00 in Berlin.
    expect(sent(api, 'POST')[0]?.body).toMatchObject({ unit: 'time', start: '2027-03-10T08:00:00.000Z' });
  });
});

describe('a plan’s own fields', () => {
  const edit = async (options: GanttWorld = {}) => {
    const found = await open(options);
    press('Edit New website');
    await screen.findByRole('dialog');
    return found;
  };

  it('sends only what was changed, against the version it was read at', async () => {
    const { api } = await edit();
    type('Name', 'Website 2');
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [patch] = sent(api, 'PATCH');
    expect(patch?.body).toEqual({ name: 'Website 2' });
    expect(patch?.headers.get('if-match')).toBe('"11"');
    await waitFor(() => expect(screen.getByRole('link', { name: 'Website 2' })).toBeTruthy());
  });

  it('sends nothing where nothing was changed', async () => {
    const { api } = await edit();
    press('Save');
    expect(await screen.findByText('Nothing changed.')).toBeTruthy();
    expect(sent(api, 'PATCH')).toHaveLength(0);
  });

  it('says that somebody else changed the plan, reads it again, and then saves over the new version', async () => {
    const { api } = await edit();
    const [website] = api.plans;
    Object.assign(website as object, { description: 'Theirs', version: 12 });
    type('Name', 'Website 2');
    press('Save');
    expect((await screen.findByRole('alert')).textContent).toMatch(/changed/i);
    await waitFor(() => expect(sent(api, 'GET').filter((r) => r.path.endsWith('/gantt/plans'))).toHaveLength(2));
    await loaded();
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const last = sent(api, 'PATCH')[1];
    // Their description isn't taken back by a field this person didn't touch.
    expect(last?.body).toEqual({ name: 'Website 2' });
    expect(last?.headers.get('if-match')).toBe('"12"');
  });

  it('shows a refusal in the dialog', async () => {
    await edit({
      more: {
        'PATCH /api/v1/plugins/products/gantt/plans/{plan_id}': () => refused(403, 'products.gantt_not_allowed'),
      },
    });
    type('Name', 'Website 2');
    press('Save');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Your role in this plan/);
  });
});

describe('one plan’s address', () => {
  it('shows the plan of that id', async () => {
    await open();
    fireEvent.click(screen.getByRole('link', { name: 'New website' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'New website' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'All plans' }).getAttribute('href')).toBe(PLANS);
  });

  it('says that there is no such plan', async () => {
    mouse();
    renderApp(`${PLANS}?plan=${taskId(555)}`, ganttWorld(), { strict: true });
    expect(await screen.findByText('There is no such plan.')).toBeTruthy();
  });
});
