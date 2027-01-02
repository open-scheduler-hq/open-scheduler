/**
 * What plans start from (M12 spec §4.5): New plan from a template, a plan saved as one, the page of the templates, and
 * a plan's copy; each refusal at its place, in both languages, and nothing of it for who may not make plans.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlanTemplate } from '../src/products/gantt/data';
import { choose, dayOf, menuEntry, mouse, setDay, setDayTime } from './controls';
import { json, refused } from './fake-api';
import { BUILT_IN, type GanttWorld, ganttWorld, PLAN, PlanServer, taskId, taskOut, templateOut } from './gantt';
import { renderApp } from './render';

// A plan opens on its chart, whose script isn't for a page that is none.
vi.mock('@open-scheduler/elements/gantt', () => {
  if (!customElements.get('os-gantt')) customElements.define('os-gantt', class extends HTMLElement {});
  return {};
});

const PLANS = '/o/a/gantt';
const TEMPLATES = `${PLANS}/templates`;
const NEW = `${PLANS}?plan=new`;
const ONE = '/api/v1/plugins/products/gantt/plans/{plan_id}';
const ALL = 'POST /api/v1/plugins/products/gantt/plans';
const LISTED = 'GET /api/v1/plugins/products/gantt/plan-templates';
const ZONE = process.env.TZ;

afterEach(() => {
  process.env.TZ = ZONE;
});

const ours = templateOut({ description: 'As we did it in spring.' });
const back = templateOut({ id: taskId(701), name: 'Trade fair', direction: 'backward', tasks: 1, days: 1 });

type World = ReturnType<typeof ganttWorld>;
const loaded = () => waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());

async function open(address: string, options: GanttWorld = {}) {
  mouse();
  const api = ganttWorld({ plans: [], templates: [{ ...ours }, { ...back }], ...options });
  const view = renderApp(address, api, { strict: true });
  await screen.findByRole('heading', { level: 1 });
  await loaded();
  return { api, ...view };
}

/** The plan's page, as its list: the chart isn't what is tested here. */
const openPlan = async (options: GanttWorld = {}) => {
  const page = await open(`${PLANS}?plan=${PLAN}&view=list`, { plans: undefined as never, ...options });
  await screen.findByRole('heading', { level: 1, name: page.api.server.plan.name });
  return page;
};

const name = () => screen.getByLabelText('Name') as HTMLInputElement;
const typeName = (value: string) => fireEvent.change(name(), { target: { value } });
const press = (label: string) => fireEvent.click(screen.getByRole('button', { name: label }));
const from = (label: RegExp) => screen.getByRole('radio', { name: label }) as HTMLInputElement;
const start = () => screen.getByRole('group', { name: /^Start/ });
const sent = (api: World, method: string, end = '') =>
  api.requests.filter((request) => request.method === method && request.path.endsWith(end));
const made = (api: World) => sent(api, 'POST', '/gantt/plans').map((request) => request.body);
const noDialog = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
const menu = async (entry: string) => {
  press('More for New website');
  fireEvent.click(await screen.findByRole('menuitem', { name: entry }));
  await screen.findByRole('dialog');
};
/** The server did it, and its answer never came: no connection, or a proxy that lost patience with it. */
const LOST = [
  ['no answer came', () => Promise.reject(new TypeError('Failed to fetch'))],
  [
    'a proxy answered for it',
    () => new Response('<h1>504</h1>', { status: 504, headers: { 'content-type': 'text/html' } }),
  ],
] as const;
/** What a group of the form shows, without its choices. */
const begin = () => screen.getByRole('group', { name: 'Begin with' });
const checked = () => screen.getAllByRole('radio').filter((each) => (each as HTMLInputElement).checked);

describe('New plan', () => {
  it('offers the empty plan first, then ours and the organization’s, each with what it is', async () => {
    await open(NEW);
    const lines = screen.getAllByRole('radio').map((each) => each.closest('label')?.textContent);
    expect(lines).toEqual([
      'Empty plan You add everything yourself.',
      'Construction 43 tasks, 298 days · A house, trade by trade.',
      'Event 32 tasks, 1 day · One day by the minute.',
      'Our relaunch 8 tasks, 30 days · As we did it in spring.',
      'Trade fair 1 task, 1 day',
    ]);
    expect(from(/^Empty plan/).checked).toBe(true);
    expect(name().value).toBe('');
  });

  it('starts one from a template, which says what the plan counts and which way', async () => {
    const { api, current } = await open(NEW);
    fireEvent.click(from(/^Construction/));
    expect(screen.queryByLabelText(/^Counted in/)).toBeNull();
    expect(screen.queryByLabelText(/^Planned/)).toBeNull();
    expect(
      screen.getByText('As in the template, it is counted in days and planned forward from its start.'),
    ).toBeTruthy();
    typeName('Our house');
    await setDay(start(), '2027-04-01');
    press('Add plan');
    await screen.findByRole('link', { name: 'All plans' });
    expect(made(api)).toEqual([
      { name: 'Our house', template: 'construction', language: 'en', start: '2027-04-01', access: 'open' },
    ]);
    expect(current()?.search).toBe(`?plan=${api.plans[0]?.id}`);
  });

  it('offers the template’s name until another one is typed', async () => {
    await open(NEW);
    fireEvent.click(from(/^Construction/));
    expect(name().value).toBe('Construction');
    fireEvent.click(from(/^Event/));
    expect(name().value).toBe('Event');
    fireEvent.click(from(/^Empty plan/));
    expect(name().value).toBe('');
    fireEvent.click(from(/^Event/));
    typeName('Open day');
    fireEvent.click(from(/^Construction/));
    expect(name().value).toBe('Open day');
    // Emptied, it stays empty while the person thinks; another template's name is offered again.
    typeName('');
    expect(name().value).toBe('');
    fireEvent.click(from(/^Our relaunch/));
    expect(name().value).toBe('Our relaunch');
  });

  it('asks for a date and a time where the template counts in times, and offers 7 o’clock', async () => {
    process.env.TZ = 'America/Lima';
    const { api } = await open(NEW);
    fireEvent.click(from(/^Event/));
    expect(start().textContent).toMatch(/07.*00.*AM/);
    await choose(screen.getByLabelText(/^Time zone/), 'Asia/Tokyo');
    press('Add plan');
    await screen.findByRole('link', { name: 'All plans' });
    expect(made(api)).toEqual([
      {
        name: 'Event',
        template: 'event',
        language: 'en',
        time_zone: 'Asia/Tokyo',
        start: '2027-03-09T22:00:00.000Z',
        access: 'open',
      },
    ]);
  });

  it('asks a template that counts back for the last day', async () => {
    const { api } = await open(NEW);
    fireEvent.click(from(/^Trade fair/));
    expect(screen.getByText('As in the template, it is counted in days and planned back from its end.')).toBeTruthy();
    press('Add plan');
    expect(await screen.findByText('Enter when it has to be finished.')).toBeTruthy();
    await setDay(screen.getByRole('group', { name: /^Last day/ }), '2027-05-31');
    press('Add plan');
    await screen.findByRole('link', { name: 'All plans' });
    expect(made(api)).toEqual([
      { name: 'Trade fair', template: back.id, language: 'en', end: '2027-06-01', access: 'open' },
    ]);
  });

  it('sends the language of an empty plan, too, as its statuses are in it', async () => {
    const { api } = await open(NEW, { language: 'de' });
    typeName('Umzug');
    press('Plan anlegen');
    await screen.findByRole('link', { name: 'Alle Pläne' });
    expect(made(api)[0]).toMatchObject({ name: 'Umzug', unit: 'day', direction: 'forward', language: 'de' });
    expect(made(api)[0]).not.toHaveProperty('template');
  });

  it('says at the templates that the chosen one was deleted meanwhile, and doesn’t take another for it', async () => {
    const { api } = await open(NEW);
    fireEvent.click(from(/^Our relaunch/));
    typeName('Ours again');
    api.templates.splice(0, 1);
    press('Add plan');
    const group = screen.getByRole('group', { name: 'Begin with' });
    await within(group).findByText('This template isn’t there any more. Choose another one.');
    await waitFor(() => expect(screen.queryByRole('radio', { name: /^Our relaunch/ })).toBeNull());
    expect(screen.getAllByRole('radio').some((each) => (each as HTMLInputElement).checked)).toBe(false);
    // What was typed is still there, and nothing is sent without a choice.
    expect(name().value).toBe('Ours again');
    press('Add plan');
    await within(group).findByText('This template isn’t there any more. Choose another one.');
    expect(made(api)).toHaveLength(1);
    fireEvent.click(from(/^Construction/));
    expect(within(group).queryByText(/isn’t there any more/)).toBeNull();
    press('Add plan');
    await screen.findByRole('link', { name: 'All plans' });
    expect(made(api)[1]).toMatchObject({ template: 'construction' });
  });

  it('says what is wrong with a broken template, and with a start its dates don’t allow', async () => {
    const at = (path: string, code: string, params: Record<string, unknown>) =>
      refused(422, 'validation_failed', { errors: [{ code, path: [path], params }] });
    const { api } = await open(NEW);
    fireEvent.click(from(/^Our relaunch/));
    api.route(ALL, () => at('template', 'products.gantt_template_broken', { where: 't1', reason: 'twice' }));
    press('Add plan');
    const group = screen.getByRole('group', { name: 'Begin with' });
    expect(await within(group).findByText(/This template can’t be used: “t1” is there twice/)).toBeTruthy();
    fireEvent.click(from(/^Construction/));
    expect(within(group).queryByText(/can’t be used/)).toBeNull();
    api.route(ALL, () => at('start', 'products.gantt_out_of_range', { name: 'Roof' }));
    press('Add plan');
    expect(await screen.findByText(/“Roof” would be before 1970 or after 2199/)).toBeTruthy();
    expect(start().closest('[data-field="start"]')?.textContent).toContain('“Roof” would be');
  });

  it.each(LOST)('says that the plan may be there when %s', async (_, lost) => {
    const { api } = await open(NEW);
    typeName('Move');
    api.route(ALL, lost);
    press('Add plan');
    expect((await screen.findByRole('alert')).textContent).toContain('The plan may have been added all the same.');
  });

  it('makes an empty plan, too, while the templates can’t be read, and has them once they can', async () => {
    let there = false;
    const { api } = await open(NEW, {
      more: { [LISTED]: () => (there ? json({ items: [...BUILT_IN, ours] }) : refused(503, 'service_unavailable')) },
    });
    expect(screen.getAllByRole('radio').map((each) => each.closest('label')?.textContent)).toEqual([
      'Empty plan You add everything yourself.',
    ]);
    expect(checked()).toHaveLength(1);
    expect(within(begin()).getByRole('alert').textContent).toMatch(/^The templates couldn’t be loaded\. Try again/);
    typeName('Move');
    await setDay(start(), '2027-04-01');
    there = true;
    fireEvent.click(within(begin()).getByRole('button', { name: 'Try again' }));
    await screen.findByRole('radio', { name: /^Our relaunch/ });
    // What was typed meanwhile is still there.
    expect([name().value, dayOf(start())]).toEqual(['Move', '2027-04-01']);
    press('Add plan');
    await screen.findByRole('link', { name: 'All plans' });
    expect(made(api)[0]).toMatchObject({ name: 'Move', unit: 'day', start: '2027-04-01' });
  });

  it('doesn’t call the template its address names deleted while the templates can’t be read', async () => {
    const { api } = await open(`${NEW}&template=${ours.id}`, {
      more: { [LISTED]: () => refused(503, 'service_unavailable') },
    });
    expect(checked()).toEqual([]);
    expect(begin().textContent).not.toContain('isn’t there any more');
    typeName('Move');
    press('Add plan');
    expect(await within(begin()).findByText('Choose what the plan begins with.')).toBeTruthy();
    fireEvent.click(from(/^Empty plan/));
    press('Add plan');
    await screen.findByRole('link', { name: 'All plans' });
    expect(made(api)).toHaveLength(1);
  });

  it('keeps the form when the templates can’t be read again after a refusal', async () => {
    const { api } = await open(NEW);
    fireEvent.click(from(/^Our relaunch/));
    typeName('Ours again');
    await setDay(start(), '2027-04-01');
    await choose(screen.getByLabelText(/^Who may see it/), 'Only the people listed in the plan');
    api.templates.splice(0, 1);
    api.route(LISTED, () => refused(503, 'service_unavailable'));
    press('Add plan');
    expect(await within(begin()).findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect([name().value, dayOf(start())]).toEqual(['Ours again', '2027-04-01']);
    fireEvent.click(from(/^Empty plan/));
    press('Add plan');
    await screen.findByRole('link', { name: 'All plans' });
    expect(made(api)[1]).toMatchObject({ name: 'Ours again', start: '2027-04-01', access: 'restricted' });
  });

  it('says so when its address names a template that isn’t there, and chooses no other', async () => {
    const { api } = await open(`${NEW}&template=${taskId(799)}`);
    expect(within(begin()).getByText('This template isn’t there any more. Choose another one.')).toBeTruthy();
    expect(checked()).toEqual([]);
    typeName('Move');
    press('Add plan');
    await waitFor(() => expect(begin().getAttribute('aria-invalid')).toBe('true'));
    expect(made(api)).toEqual([]);
  });

  it('keeps the day and time that were entered when a template is chosen, and else offers the template’s', async () => {
    vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['en-GB']); // 24 hours, to type a time
    await open(NEW);
    await choose(screen.getByLabelText(/^Counted in/), 'Times of day');
    expect(dayOf(start())).toBe('2027-03-10T09:00');
    fireEvent.click(from(/^Event/));
    expect(dayOf(start())).toBe('2027-03-10T07:00');
    fireEvent.click(from(/^Empty plan/));
    expect(dayOf(start())).toBe('2027-03-10T09:00');
    await setDayTime(start(), '2027-05-04T10:30');
    fireEvent.click(from(/^Event/));
    expect(dayOf(start())).toBe('2027-05-04T10:30');
    // A plan of days asks for a day of its own.
    fireEvent.click(from(/^Construction/));
    expect(dayOf(start())).toBe('2027-03-10');
    fireEvent.click(from(/^Event/));
    expect(dayOf(start())).toBe('2027-05-04T10:30');
  });

  it('opens with the template its address names', async () => {
    await open(`${NEW}&template=${ours.id}`);
    expect(from(/^Our relaunch/).checked).toBe(true);
    expect(name().value).toBe('Our relaunch');
  });

  it('shows the first of many, and all when asked', async () => {
    const many = Array.from({ length: 12 }, (_, n) => templateOut({ id: taskId(750 + n), name: `Ours ${n + 1}` }));
    await open(`${NEW}&template=${taskId(761)}`, { templates: many });
    // Those we have, the first six, and the chosen one, which is never hidden.
    expect(screen.getAllByRole('radio', { name: /^Ours/ })).toHaveLength(7);
    expect(from(/^Ours 12/).checked).toBe(true);
    press('Show all 12');
    expect(screen.getAllByRole('radio', { name: /^Ours/ })).toHaveLength(12);
  });
});

describe('a list without plans', () => {
  it('offers the templates, each to start from', async () => {
    await open(PLANS);
    expect(screen.getByText('There are no plans yet.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('link', { name: 'New plan from “Construction”' }));
    await screen.findByRole('dialog');
    await loaded();
    expect(from(/^Construction/).checked).toBe(true);
  });

  it('has each as a heading right under the page’s, and none left out between', async () => {
    await open(PLANS);
    await screen.findByRole('link', { name: 'New plan from “Construction”' });
    const headings = within(screen.getByRole('main')).getAllByRole('heading');
    expect(headings.map((each) => `${each.tagName} ${each.textContent}`)).toEqual([
      'H1 Plans',
      'H2 Construction',
      'H2 Event',
      'H2 Our relaunch',
      'H2 Trade fair',
    ]);
  });

  it('offers them to nobody who may not make plans', async () => {
    const { api } = await open(PLANS, { make: false });
    expect(screen.getByText('There are no plans yet.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^New plan/ })).toBeNull();
    expect(sent(api, 'GET', '/plan-templates')).toEqual([]);
  });
});

describe('saving a plan as a template', () => {
  it('asks for a name, a description and whether the notes go along, and says what stays out', async () => {
    const { api } = await openPlan();
    await menu('Save as a template');
    const dialog = screen.getByRole('dialog');
    const said = [...dialog.querySelectorAll('p')].map((each) => each.textContent);
    expect(said).toContain(
      'Goes along: the tasks with their names, dates and links, marked periods, values of the plan’s own fields, shared views.',
    );
    expect(said).toContain('Stays out: progress, status, people and history. Notes too, unless you choose them below.');
    expect(dialog.textContent).not.toContain('can’t open this plan');
    expect(name().value).toBe('New website');
    const notes = screen.getByRole('checkbox', { name: /^With the notes/ }) as HTMLInputElement;
    expect(notes.checked).toBe(false);
    typeName('Relaunch in spring');
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Two months.' } });
    press('Save');
    await noDialog();
    expect(sent(api, 'POST', '/template').map((request) => request.body)).toEqual([
      { name: 'Relaunch in spring', description: 'Two months.', with_notes: false },
    ]);
    expect(await screen.findByText('Template “Relaunch in spring” saved. New plans can start from it.')).toBeTruthy();
  });

  it('says of a restricted plan that more people than the plan’s will see what is in it', async () => {
    await openPlan({ server: new PlanServer({ access: 'restricted' }, [taskOut(1)]) });
    await menu('Save as a template');
    expect(screen.getByRole('dialog').textContent).toContain(
      'Everyone who may add plans can see all of this then, even those who can’t open this plan.',
    );
  });

  it('says at the name that it is taken, and what is to be done when there are too many', async () => {
    const { api } = await openPlan();
    await menu('Save as a template');
    typeName('our relaunch');
    press('Save');
    expect(
      await screen.findByText('There’s a template named “our relaunch” already. Choose another name.'),
    ).toBeTruthy();
    expect(name().getAttribute('aria-invalid')).toBe('true');
    api.route(`POST ${ONE}/template`, () =>
      refused(409, 'products.gantt_too_many_templates', { params: { max: 200 } }),
    );
    typeName('Another');
    press('Save');
    expect((await screen.findByRole('alert')).textContent).toContain('There can be at most 200 templates.');
  });

  it('is for its managers who may make plans', async () => {
    const entries = async (options: GanttWorld) => {
      const page = await openPlan(options);
      const button = screen.queryByRole('button', { name: 'More for New website' });
      if (button) fireEvent.click(button);
      const found = ['Save as a template', 'Copy plan'].map((entry) => menuEntry(entry) !== null);
      page.unmount();
      return [button !== null, ...found];
    };
    const viewer = new PlanServer({ own_role: 'viewer' }, [taskOut(1)]);
    expect(await entries({})).toEqual([true, true, true]);
    expect(await entries({ make: false })).toEqual([true, false, false]);
    expect(await entries({ server: viewer })).toEqual([true, false, true]);
    expect(await entries({ server: viewer, make: false })).toEqual([false, false, false]);
  });
});

describe('what waits for the plan’s last change', () => {
  const UNDO = `POST ${ONE}/undo`;
  const ENTRIES = [
    ['Save as a template', 'Save', '/template', 'The template wasn’t saved'],
    ['Copy plan', 'Copy plan', '/copy', 'The copy wasn’t made'],
  ] as const;
  /** The plan with a change of hers that she can take back: that keeps no dialog open. */
  const changed = async () => {
    const server = new PlanServer({}, [taskOut(1, { name: 'Design' })]);
    server.change('u-alice', 'mine', [{ op: 'task.change', id: taskId(1), version: 1, name: 'Layout' }]);
    return openPlan({ server });
  };
  const soon = () => act(() => new Promise((resolve) => setTimeout(resolve, 60)));

  it.each(ENTRIES)('%s is sent only once the server has it', async (entry, button, end) => {
    const page = await changed();
    const { api } = page;
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    api.route(UNDO, async (request) => {
      await held;
      return json(api.server.takeBack('u-alice', (request.body as { id: string }).id, 'undo'));
    });
    press('Undo');
    await waitFor(() => expect(sent(api, 'POST', '/undo')).toHaveLength(1));
    await menu(entry);
    press(button);
    await soon();
    expect(sent(api, 'POST', end)).toEqual([]);
    answer();
    await waitFor(() => expect(sent(api, 'POST', end)).toHaveLength(1));
    await noDialog();
    expect(sent(api, 'POST', end)).toHaveLength(1);
  });

  it.each(ENTRIES)('%s isn’t sent while that change can’t be, and says what to do', async (entry, button, end, not) => {
    const { api } = await changed();
    api.route(UNDO, () => Promise.reject(new TypeError('Failed to fetch')));
    press('Undo');
    await screen.findByText(/^No connection\. Your change is saved/);
    await menu(entry);
    typeName('Spring');
    press(button);
    expect((await screen.findByRole('alert')).textContent).toBe(
      `No connection. ${not}. Try again when the connection is back.`,
    );
    expect(name().value).toBe('Spring');
    await soon();
    expect(sent(api, 'POST', end)).toEqual([]);
  });
});

it.each(LOST)('says that the template may be there when %s', async (_, lost) => {
  const { api } = await openPlan();
  await menu('Save as a template');
  api.route(`POST ${ONE}/template`, lost);
  press('Save');
  expect((await screen.findByRole('alert')).textContent).toContain('The template may have been saved all the same.');
});

describe('copying a plan', () => {
  it('asks for a name and the start, both filled in, and opens the copy', async () => {
    const { api, current } = await openPlan();
    await menu('Copy plan');
    expect(name().value).toBe('New website (copy)');
    expect(dayOf(start())).toBe('2027-03-01');
    expect(screen.getByRole('dialog').textContent).toContain('Nothing in it is done yet.');
    expect(screen.getByRole('dialog').textContent).not.toContain('only person');
    expect(screen.getByRole('dialog').textContent).toContain('At first, only you can change the copy.');
    await setDay(start(), '2027-06-01');
    press('Copy plan');
    expect(await screen.findByRole('heading', { level: 1, name: 'New website (copy)' })).toBeTruthy();
    expect(sent(api, 'POST', '/copy').map((request) => request.body)).toEqual([
      { name: 'New website (copy)', start: '2027-06-01' },
    ]);
    expect(current()?.search).toBe(`?plan=${api.plans.at(-1)?.id}`);
    expect(await screen.findByText('This is the copy of “New website”.')).toBeTruthy();
  });

  it('asks for the last day of a plan that counts back, and sends the day after it', async () => {
    const server = new PlanServer({ direction: 'backward', anchor: '2027-06-01', access: 'restricted' }, [taskOut(1)]);
    const { api } = await openPlan({ server });
    await menu('Copy plan');
    const last = screen.getByRole('group', { name: /^Last day/ });
    expect(dayOf(last)).toBe('2027-05-31');
    expect(screen.getByRole('dialog').textContent).toContain('You are the only person in the copy.');
    expect(screen.getByRole('dialog').textContent).not.toContain('At first');
    await setDay(last, '2027-09-30');
    press('Copy plan');
    await screen.findByRole('heading', { level: 1, name: 'New website (copy)' });
    expect(sent(api, 'POST', '/copy')[0]?.body).toEqual({ name: 'New website (copy)', end: '2027-10-01' });
  });

  it('keeps a long name within what a name can have', async () => {
    const server = new PlanServer({ name: 'x'.repeat(200) }, [taskOut(1)]);
    await openPlan({ server });
    press(`More for ${server.plan.name}`);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy plan' }));
    await screen.findByRole('dialog');
    expect(name().value).toHaveLength(200);
    expect(name().value.endsWith('x (copy)')).toBe(true);
  });

  it('leaves the start to the server where nobody changed it', async () => {
    // The hour that comes twice in autumn: written down, nothing says which of the two it is.
    const server = new PlanServer({ unit: 'time', time_zone: 'Europe/Berlin', anchor: '2027-10-31T01:30:00Z' }, [
      taskOut(1),
    ]);
    const { api } = await openPlan({ server });
    await menu('Copy plan');
    expect(dayOf(start())).toBe('2027-10-31T02:30');
    press('Copy plan');
    await screen.findByRole('heading', { level: 1, name: 'New website (copy)' });
    expect(sent(api, 'POST', '/copy')[0]?.body).toEqual({ name: 'New website (copy)' });
  });

  it.each([
    ['a viewer', { own_role: 'viewer' as const }],
    ['a manager of an archived plan', { archived: true }],
  ])('can be done by %s', async (_, overrides) => {
    const { api } = await openPlan({ server: new PlanServer(overrides, [taskOut(1)]) });
    await menu('Copy plan');
    typeName('Mine now');
    press('Copy plan');
    expect(await screen.findByRole('heading', { level: 1, name: 'Mine now' })).toBeTruthy();
    expect(sent(api, 'POST', '/copy').map((request) => request.body)).toEqual([{ name: 'Mine now' }]);
  });

  it('says at the date that it is out of range, and that the copy may be there when no answer came', async () => {
    const { api } = await openPlan();
    await menu('Copy plan');
    api.route(`POST ${ONE}/copy`, () =>
      refused(422, 'validation_failed', {
        errors: [{ code: 'products.gantt_out_of_range', path: ['start'], params: { name: 'Roof' } }],
      }),
    );
    press('Copy plan');
    expect(await screen.findByText(/“Roof” would be before 1970 or after 2199/)).toBeTruthy();
    for (const [, lost] of LOST) {
      api.route(`POST ${ONE}/copy`, lost);
      press('Copy plan');
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
      await waitFor(() =>
        expect(screen.getByRole('alert').textContent).toContain('The copy may have been made all the same.'),
      );
    }
  });
});

describe('the page of the templates', () => {
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"]`);

  it('has the organization’s own first, then ours, each with its numbers and a way to start from it', async () => {
    await open(TEMPLATES);
    expect(screen.getByRole('heading', { level: 1, name: 'Templates' })).toBeTruthy();
    const parts = within(screen.getByRole('main')).getAllByRole('heading', { level: 2 });
    expect(parts.map((each) => each.textContent)).toEqual(['From your organization', 'Included']);
    expect(row(ours.id)?.textContent).toContain('8 tasks, 30 days');
    expect(row(ours.id)?.textContent).toContain('As we did it in spring.');
    expect(row('construction')?.textContent).toContain('43 tasks, 298 days');
    // There is nothing to say of an empty plan, and nobody changes what came with the product.
    expect(row('blank')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit Construction' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit Our relaunch' })).toBeTruthy();
  });

  it('starts a plan from one over the page, and comes back to it', async () => {
    const { api, current } = await open(TEMPLATES);
    fireEvent.click(screen.getByRole('link', { name: 'New plan from “Our relaunch”' }));
    await screen.findByRole('dialog');
    await loaded();
    expect(from(/^Our relaunch/).checked).toBe(true);
    press('Cancel');
    await noDialog();
    expect(current()?.pathname).toBe(TEMPLATES);
    fireEvent.click(screen.getByRole('link', { name: 'New plan from “Construction”' }));
    await screen.findByRole('dialog');
    await loaded();
    press('Add plan');
    await screen.findByRole('link', { name: 'All plans' });
    expect(made(api)[0]).toMatchObject({ template: 'construction' });
    expect(current()?.pathname).toBe(PLANS);
  });

  it('changes a name and a description, and sends only what was changed', async () => {
    const { api } = await open(TEMPLATES);
    press('Edit Our relaunch');
    await screen.findByRole('dialog');
    typeName('Relaunch');
    press('Save');
    await noDialog();
    await waitFor(() => expect(row(ours.id)?.textContent).toContain('Relaunch'));
    press('Edit Relaunch');
    await screen.findByRole('dialog');
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: '' } });
    press('Save');
    await noDialog();
    expect(sent(api, 'PATCH').map((request) => request.body)).toEqual([{ name: 'Relaunch' }, { description: '' }]);
    press('Edit Relaunch');
    await screen.findByRole('dialog');
    press('Save');
    expect(await screen.findByText('Nothing changed.')).toBeTruthy();
    expect(sent(api, 'PATCH')).toHaveLength(2);
  });

  it('says at the name that it is taken', async () => {
    await open(TEMPLATES);
    press('Edit Our relaunch');
    await screen.findByRole('dialog');
    typeName('Trade fair');
    press('Save');
    expect(await screen.findByText(/There’s a template named “Trade fair” already/)).toBeTruthy();
    expect(name().getAttribute('aria-invalid')).toBe('true');
  });

  it('asks before it deletes one, and says that plans made from it stay', async () => {
    const { api } = await open(TEMPLATES);
    press('Edit Our relaunch');
    await screen.findByRole('dialog');
    press('Delete template');
    expect(screen.getByText('Delete “Our relaunch”? Plans made from it stay as they are.')).toBeTruthy();
    expect(sent(api, 'DELETE')).toEqual([]);
    press('Yes, delete it');
    await noDialog();
    expect(await screen.findByText('Template “Our relaunch” deleted.')).toBeTruthy();
    await waitFor(() => expect(row(ours.id)).toBeNull());
  });

  it('copes with one that somebody else deleted meanwhile', async () => {
    const { api } = await open(TEMPLATES);
    press('Edit Our relaunch');
    await screen.findByRole('dialog');
    api.templates.splice(0, 1);
    typeName('Relaunch');
    const description = () => screen.getByLabelText('Description') as HTMLTextAreaElement;
    fireEvent.change(description(), { target: { value: 'All we learned since.' } });
    press('Save');
    const gone = await screen.findByText('This template isn’t there any more.');
    // What was typed is still there to be copied, with nothing left to save or to delete.
    expect([name().value, description().value]).toEqual(['Relaunch', 'All we learned since.']);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete template' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(document.activeElement?.contains(gone)).toBe(true));
    expect(document.activeElement).not.toBe(document.body);
    await waitFor(() => expect(row(ours.id)).toBeNull());
    expect([name().value, description().value]).toEqual(['Relaunch', 'All we learned since.']);
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1) as HTMLElement);
    await noDialog();
    expect(row(ours.id)).toBeNull();
    press('Edit Trade fair');
    await screen.findByRole('dialog');
    api.templates.splice(0, 1);
    press('Delete template');
    press('Yes, delete it');
    // Gone already: what was asked for holds.
    expect(await screen.findByText('Template “Trade fair” deleted.')).toBeTruthy();
  });

  it('has one that can’t be read any more only to be deleted, and starts no plan from it', async () => {
    // As the server lists one whose plan it can't read: the four facts say nothing.
    const broken: PlanTemplate = {
      id: taskId(790),
      name: 'Old hall',
      description: 'Before the move.',
      unit: 'day',
      direction: 'forward',
      tasks: 0,
      days: 0,
      built_in: false,
      broken: true,
    };
    const page = await open(TEMPLATES, { templates: [ours, broken] });
    const line = row(broken.id) as HTMLElement;
    expect(line.textContent).toContain('Old hall');
    expect(line.textContent).toContain('This template can’t be read any more.');
    expect(line.textContent).not.toContain('0 tasks');
    expect(within(line).queryByRole('link')).toBeNull();
    expect(within(line).getAllByRole('button')).toHaveLength(1);
    page.api.route('DELETE /api/v1/plugins/products/gantt/plan-templates/{template_id}', () =>
      refused(403, 'products.gantt_not_allowed'),
    );
    fireEvent.click(within(line).getByRole('button', { name: 'Delete template' }));
    expect(line.textContent).toContain('Plans made from it stay as they are.');
    fireEvent.click(within(line).getByRole('button', { name: 'Yes, delete it' }));
    expect((await screen.findByRole('alert')).textContent).not.toBe('');
    expect(row(broken.id)).toBeTruthy();
    page.unmount();

    const again = await open(TEMPLATES, { templates: [ours, broken] });
    fireEvent.click(screen.getByRole('button', { name: 'Delete template' }));
    press('Yes, delete it');
    expect(await screen.findByText('Template “Old hall” deleted.')).toBeTruthy();
    await waitFor(() => expect(row(broken.id)).toBeNull());
    expect(sent(again.api, 'DELETE')).toHaveLength(1);
    again.unmount();

    await open(NEW, { templates: [ours, broken] });
    await loaded();
    expect(from(/^Our relaunch/)).toBeTruthy();
    expect(screen.queryByRole('radio', { name: /^Old hall/ })).toBeNull();
  });

  it('has the templates that New plan over it has: those of the product’s own workspace', async () => {
    const elsewhere = '0193a0a0-0000-7000-8000-0000000000c9';
    const { api } = await open(TEMPLATES, {
      more: {
        'GET /api/v1/plugins/products/gantt': () =>
          json({
            workspace_id: elsewhere,
            can: { make: true },
            user_id: 'u-alice',
            time_zone: 'Europe/Berlin',
            today: '2027-03-10',
            week_start: 1,
          }),
      },
    });
    fireEvent.click(screen.getByRole('link', { name: 'New plan from “Our relaunch”' }));
    await screen.findByRole('dialog');
    await loaded();
    const asked = sent(api, 'GET', '/plan-templates').map((request) => request.query.get('workspace_id'));
    expect(new Set(asked)).toEqual(new Set([elsewhere]));
  });

  it('shows a new organization what it can do there, and how', async () => {
    await open(TEMPLATES, { templates: [] });
    expect(screen.getByText('There are no templates of your own yet.')).toBeTruthy();
    expect(screen.getByText(/choose “Save as a template” in the plan’s menu/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to the plans' }).getAttribute('href')).toBe(PLANS);
    expect(row('construction')).toBeTruthy();
  });

  it('isn’t there for who may not make plans, nor its entry in the navigation', async () => {
    const { api } = await open(TEMPLATES, { make: false });
    expect(screen.queryByRole('heading', { level: 1, name: 'Templates' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Templates' })).toBeNull();
    expect(sent(api, 'GET', '/plan-templates')).toEqual([]);
  });

  it('has its entry below Plans, and speaks German', async () => {
    await open(TEMPLATES, { language: 'de', templates: [] });
    const entries = screen.getAllByRole('link').map((each) => each.textContent);
    expect(entries).toContain('Pläne');
    expect(entries.indexOf('Vorlagen')).toBe(entries.indexOf('Pläne') + 1);
    expect(screen.getByRole('heading', { level: 1, name: 'Vorlagen' })).toBeTruthy();
    expect(row('construction')?.textContent).toContain('43 Aufgaben, 298 Tage');
    expect(document.body.textContent).not.toMatch(/Arbeitsbereich|Ressourcentyp|Buchungsart|app\.gantt|products\./);
  });
});

it('names a plan’s copy and template in German', async () => {
  const api = ganttWorld({ language: 'de', server: new PlanServer({}, [taskOut(1)]) });
  mouse();
  renderApp(`${PLANS}?plan=${PLAN}&view=list`, api, { strict: true });
  fireEvent.click(await screen.findByRole('button', { name: 'Mehr zu New website' }));
  expect(await screen.findByRole('menuitem', { name: 'Als Vorlage speichern' })).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Plan kopieren' }));
  await screen.findByRole('dialog');
  expect(name().value).toBe('New website (Kopie)');
});
