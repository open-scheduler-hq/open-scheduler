/**
 * A plan's marked periods (M12 spec §4.2, §5.1): the dialog that lists, adds, changes and deletes them, each with an
 * undo; the line over the list; what the chart is given; and their sentences in the history.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { HistoryEntry, Period } from '../src/products/gantt/data';
import { dayOf, mouse, setDay, setDayTime } from './controls';
import { json, refused } from './fake-api';
import {
  type GanttWorld,
  ganttWorld,
  MAX_PERIODS,
  PLAN,
  PlanServer,
  periodOut,
  settingsOut,
  taskId,
  taskOut,
} from './gantt';
import { renderApp } from './render';

vi.mock('@open-scheduler/elements/gantt', () => {
  class Element extends HTMLElement {
    apply() {}
  }
  if (!customElements.get('os-gantt')) customElements.define('os-gantt', Element);
  return {};
});

const PAGE = `/o/a/gantt?plan=${PLAN}`;
const CHANGES = 'POST /api/v1/plugins/products/gantt/plans/{plan_id}/changes';

const fair = periodOut(1, { name: 'Trade fair', color: '#c0392b', start: '2027-02-18', end: '2027-02-25' });
const closed = periodOut(2, { name: 'Site closed', start: '2027-03-01', end: '2027-03-06' });

const plan = (periods: readonly Period[] = [closed, fair], overrides = {}) =>
  new PlanServer(overrides, [taskOut(1, { name: 'Dig' })], [], periods);

async function open(options: GanttWorld = {}, query = '&view=list') {
  mouse();
  const api = ganttWorld({ server: plan(), ...options });
  const view = renderApp(`${PAGE}${query}`, api, { strict: true });
  await screen.findByRole('heading', { level: 1, name: 'New website' });
  await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
  return { api, ...view };
}

const press = (name: string | RegExp, scope: HTMLElement = document.body) =>
  fireEvent.click(within(scope).getByRole('button', { name }));
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const plain = (text: string | null | undefined) => (text ?? '').replace(/[\u2009\u202f]/g, ' ');

/** Opens the dialog from the plan's menu. */
async function marked(title = 'Marked periods', more = 'More for New website') {
  press(more);
  fireEvent.click(await screen.findByRole('menuitem', { name: title }));
  return screen.findByRole('dialog', { name: title });
}
const rows = () =>
  [...document.querySelectorAll('[role="dialog"] [data-period]')].map((row) =>
    plain(row.querySelector('[data-says]')?.textContent),
  );
const dialog = () => screen.getByRole('dialog');
const field = (name: string) => document.querySelector<HTMLElement>(`[role="dialog"] [data-field="${name}"]`);
const dateIn = (label: RegExp) => within(dialog()).getByLabelText(label);

type World = ReturnType<typeof ganttWorld>;
const operations = (api: World) =>
  api.requests
    .filter((request) => request.method === 'POST' && request.path.endsWith('/changes'))
    .flatMap((request) => (request.body as { operations: Record<string, unknown>[] }).operations);

describe('the dialog', () => {
  it('lists them by date, each with its days', async () => {
    await open();
    await marked();
    expect(rows()).toEqual(['Trade fair Feb 18 – 24, 2027', 'Site closed Mar 1 – 5, 2027']);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('says without any what they are for, with examples, and that they move nothing', async () => {
    await open({ server: plan([]) });
    const text = (await marked()).textContent;
    expect(text).toContain('“Trade fair”');
    expect(text).toContain('“Site closed”');
    expect(text).toContain('moves no tasks');
    expect(rows()).toEqual([]);
  });

  it('adds one in the same dialog: the last day counts in, and one Undo takes it away', async () => {
    const { api } = await open({ server: plan([]) });
    await marked();
    press('Add a period');
    await screen.findByRole('dialog', { name: 'Add a period' });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    type(/^Name/, '  Trade fair ');
    await setDay(dateIn(/^From/), '2027-02-18');
    await setDay(dateIn(/^To/), '2027-02-24');
    press('Add');
    await screen.findByRole('dialog', { name: 'Marked periods' });
    expect(operations(api)).toEqual([
      {
        op: 'period.add',
        id: expect.any(String),
        name: 'Trade fair',
        color: null,
        start: '2027-02-18',
        end: '2027-02-25',
      },
    ]);
    expect(rows()).toEqual(['Trade fair Feb 18 – 24, 2027']);
    expect(within(dialog()).getByRole('status').textContent).toContain('“Trade fair” added.');
    press('Undo', dialog());
    await waitFor(() => expect(rows()).toEqual([]));
    expect(within(dialog()).getByText('Undone.')).toBeTruthy();
  });

  it('asks for a name and both days, each at its field', async () => {
    const { api } = await open();
    await marked();
    press('Add a period');
    press('Add');
    expect(await screen.findByText('Enter a name.')).toBeTruthy();
    type(/^Name/, 'Fair');
    press('Add');
    await waitFor(() => expect(field('start')?.querySelector('[aria-invalid="true"]')).toBeTruthy());
    expect(field('end')?.querySelector('[aria-invalid="true"]')).toBeTruthy();
    expect(operations(api)).toEqual([]);
  });

  it('changes only what was changed, and says it', async () => {
    const { api } = await open();
    await marked();
    press('Edit “Site closed”');
    await screen.findByRole('dialog', { name: 'Edit “Site closed”' });
    expect([dayOf(dateIn(/^From/)), dayOf(dateIn(/^To/))]).toEqual(['2027-03-01', '2027-03-05']);
    await setDay(dateIn(/^To/), '2027-03-12');
    press('Save');
    await screen.findByRole('dialog', { name: 'Marked periods' });
    expect(operations(api)).toEqual([{ op: 'period.change', id: closed.id, end: '2027-03-13' }]);
    await waitFor(() => expect(rows()).toContain('Site closed Mar 1 – 12, 2027'));
    expect(within(dialog()).getByRole('status').textContent).toContain('“Site closed” changed.');
  });

  describe('while somebody else changes the period whose form is open', () => {
    const theirs = (api: World, values: Record<string, unknown>) => {
      api.server.change('u-ben', 'theirs', [{ op: 'period.change', id: closed.id, ...values }]);
      act(() => api.stream.heard(PLAN, { revision: api.server.plan.revision }));
    };
    const MEANWHILE = /^Somebody has changed this period in the meantime\./;
    const name = () => (screen.getByLabelText(/^Name/) as HTMLInputElement).value;

    it('takes what they changed into the fields that were not touched, and says so', async () => {
      const { api } = await open();
      await marked();
      press('Edit “Site closed”');
      await setDay(dateIn(/^To/), '2027-03-12');
      theirs(api, { name: 'No work', start: '2027-03-02', color: '#c0392b' });
      expect((await screen.findByText(MEANWHILE)).closest('[role="status"]')).toBeTruthy();
      expect(screen.getByRole('dialog', { name: 'Edit “No work”' })).toBeTruthy();
      expect(name()).toBe('No work');
      expect([dayOf(dateIn(/^From/)), dayOf(dateIn(/^To/))]).toEqual(['2027-03-02', '2027-03-12']);
      expect((screen.getByLabelText(/^Color/) as HTMLInputElement).value).toBe('#c0392b');
      press('Save');
      await screen.findByRole('dialog', { name: 'Marked periods' });
      expect(operations(api)).toEqual([{ op: 'period.change', id: closed.id, end: '2027-03-13' }]);
      await waitFor(() => expect(rows()).toContain('No work Mar 2 – 12, 2027'));
      expect(within(dialog()).getByRole('status').textContent).toContain('“No work” changed.');
    });

    it('keeps what was typed, in the same field too', async () => {
      const { api } = await open();
      await marked();
      press('Edit “Site closed”');
      type(/^Name/, 'Shut');
      theirs(api, { name: 'No work' });
      await screen.findByText(MEANWHILE);
      expect(name()).toBe('Shut');
      press('Save');
      await screen.findByRole('dialog', { name: 'Marked periods' });
      expect(operations(api)).toEqual([{ op: 'period.change', id: closed.id, name: 'Shut' }]);
    });

    it('sends nothing where they did the same', async () => {
      const { api } = await open();
      await marked();
      press('Edit “Site closed”');
      type(/^Name/, 'No work');
      theirs(api, { name: 'No work' });
      await screen.findByText(MEANWHILE);
      press('Save');
      await screen.findByRole('dialog', { name: 'Marked periods' });
      expect(operations(api)).toEqual([]);
    });

    it('says nothing when it was another period', async () => {
      const { api } = await open();
      await marked();
      press('Edit “Trade fair”');
      theirs(api, { name: 'No work' });
      await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
      expect(screen.queryByText(MEANWHILE)).toBeNull();
    });
  });

  it('sends one change for two presses in a row', async () => {
    const { api } = await open();
    await marked();
    const button = screen.getByRole('button', { name: 'Delete “Trade fair”' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(rows()).toHaveLength(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(operations(api)).toEqual([{ op: 'period.delete', id: fair.id }]);
    expect(within(dialog()).queryByRole('alert')).toBeNull();
  });

  for (const { what, now, why } of [
    {
      what: 'the plan is archived',
      now: { archived: true },
      why: 'This plan was archived in the meantime, so nothing in it can be changed.',
    },
    {
      what: 'the reader may only view it',
      now: { own_role: 'viewer' as const },
      why: 'You can only view this plan now.',
    },
  ]) {
    const becomes = (api: World) => {
      Object.assign(api.server.plan, now);
      act(() => api.stream.heard(PLAN, { revision: api.server.plan.revision }));
    };

    it(`keeps what was typed when ${what} meanwhile, only to read, and says why`, async () => {
      const { api } = await open();
      await marked();
      press('Add a period');
      type(/^Name/, 'Fair');
      becomes(api);
      await screen.findByText(`${why} What you typed is still here to copy.`);
      const field = screen.getByLabelText(/^Name/) as HTMLInputElement;
      expect([field.value, field.disabled]).toEqual(['Fair', true]);
      expect(within(dialog()).queryByRole('button', { name: 'Add' })).toBeNull();
      press('Close', document.querySelector('[role="dialog"] .actions') as HTMLElement);
      // Back in the list, which is only to read too.
      await screen.findByRole('dialog', { name: 'Marked periods' });
      expect(screen.getByText(why)).toBeTruthy();
      for (const button of ['Edit “Trade fair”', 'Delete “Trade fair”', 'Add a period']) {
        expect((screen.getByRole('button', { name: button }) as HTMLButtonElement).disabled).toBe(true);
      }
    });
  }

  it('offers no “Undo” beside what was done once anything else has changed the plan', async () => {
    const { api } = await open();
    await marked();
    press('Delete “Trade fair”');
    const said = await within(dialog()).findByText('“Trade fair” deleted.');
    expect(within(dialog()).getByRole('button', { name: 'Undo' })).toBeTruthy();
    api.server.change('u-alice', 'on the phone', [{ op: 'task.change', id: taskId(1), version: 1, name: 'Dig more' }]);
    act(() => api.stream.heard(PLAN, { revision: api.server.plan.revision }));
    await waitFor(() => expect(within(dialog()).queryByRole('button', { name: 'Undo' })).toBeNull());
    expect(said.isConnected).toBe(true);
  });

  it('sends nothing for a period that was left as it is', async () => {
    const { api } = await open();
    await marked();
    press('Edit “Site closed”');
    press('Save');
    await screen.findByRole('dialog', { name: 'Marked periods' });
    expect(operations(api)).toEqual([]);
    expect(within(dialog()).queryByText(/changed/)).toBeNull();
  });

  it('takes the chart’s own color again with one press', async () => {
    const { api } = await open();
    await marked();
    press('Edit “Trade fair”');
    expect((screen.getByLabelText(/^Color/) as HTMLInputElement).value).toBe('#c0392b');
    press('Use the chart’s own');
    expect(screen.getByText('The chart’s own')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Use the chart’s own' })).toBeNull();
    press('Save');
    await screen.findByRole('dialog', { name: 'Marked periods' });
    expect(operations(api)).toEqual([{ op: 'period.change', id: fair.id, color: null }]);
  });

  it('takes the color that the chart has by itself as any other, when somebody picks it', async () => {
    const { api } = await open();
    await marked();
    press('Edit “Trade fair”');
    type(/^Color/, '#546e7a');
    expect(screen.queryByText('The chart’s own')).toBeNull();
    press('Save');
    await screen.findByRole('dialog', { name: 'Marked periods' });
    expect(operations(api)).toEqual([{ op: 'period.change', id: fair.id, color: '#546e7a' }]);
  });

  it('deletes at once, and the line that says so takes it back', async () => {
    const { api } = await open();
    await marked();
    press('Delete “Trade fair”');
    await waitFor(() => expect(rows()).toEqual(['Site closed Mar 1 – 5, 2027']));
    expect(operations(api)).toEqual([{ op: 'period.delete', id: fair.id }]);
    expect(within(dialog()).getByRole('status').textContent).toContain('“Trade fair” deleted.');
    press('Undo', dialog());
    await waitFor(() => expect(rows()).toHaveLength(2));
  });

  it('leaves the last sentence with its Undo on the page when it closes', async () => {
    await open();
    await marked();
    press('Delete “Trade fair”');
    await waitFor(() => expect(rows()).toHaveLength(1));
    press('Close', document.querySelector('[role="dialog"] .actions') as HTMLElement);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const said = (await screen.findByText('“Trade fair” deleted.')).closest<HTMLElement>('.MuiAlert-root');
    press('Undo', said as HTMLElement);
    expect(await screen.findByText('Undone.')).toBeTruthy();
    expect(screen.queryByText('“Trade fair” deleted.')).toBeNull();
  });

  it('asks before what was typed is given up, and goes back to the list then', async () => {
    await open();
    await marked();
    press('Add a period');
    type(/^Name/, 'Fair');
    press('Cancel');
    expect(await screen.findByText('Discard your changes?')).toBeTruthy();
    press('Keep editing');
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Fair');
    press('Cancel');
    press('Discard');
    expect(await screen.findByRole('dialog', { name: 'Marked periods' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Add a period'));
  });

  it('says at its field that it ends before it begins', async () => {
    await open();
    await marked();
    press('Edit “Site closed”');
    await setDay(dateIn(/^To/), '2027-02-20');
    press('Save');
    await waitFor(() => expect(field('end')?.querySelector('[aria-invalid="true"]')).toBeTruthy());
    expect(field('start')?.querySelector('[aria-invalid="true"]')).toBeNull();
    expect(dayOf(dateIn(/^To/))).toBe('2027-02-20');
  });

  it('says that a plan has no room for one more, and keeps what was typed', async () => {
    const many = Array.from({ length: MAX_PERIODS }, (_, n) => periodOut(n, { name: `P${n}` }));
    await open({ server: plan(many) });
    await marked();
    press('Add a period');
    type(/^Name/, 'Fair');
    await setDay(dateIn(/^From/), '2027-02-18');
    await setDay(dateIn(/^To/), '2027-02-24');
    press('Add');
    expect((await screen.findByRole('alert')).textContent).toContain('at most 200 marked periods');
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Fair');
  });

  it('keeps what was typed when somebody deletes the period meanwhile, and can add it again', async () => {
    const { api } = await open();
    await marked();
    press('Edit “Site closed”');
    type(/^Name/, 'No work');
    api.server.change('u-ben', 'theirs', [{ op: 'period.delete', id: closed.id }]);
    press('Save'); // before the page has heard of it
    expect(await screen.findByText(/Somebody has deleted this period/)).toBeTruthy();
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('No work');
    press('Add as a new one');
    await screen.findByRole('dialog', { name: 'Marked periods' });
    expect(operations(api).at(-1)).toEqual({
      op: 'period.add',
      id: expect.any(String),
      name: 'No work',
      color: closed.color,
      start: '2027-03-01',
      end: '2027-03-06',
    });
    expect(operations(api).at(-1)?.id).not.toBe(closed.id);
    expect(rows()).toContain('No work Mar 1 – 5, 2027');
  });

  it('says in the list why a deletion was refused', async () => {
    const { api } = await open();
    await marked();
    api.server.change('u-ben', 'theirs', [{ op: 'period.delete', id: fair.id }]);
    press('Delete “Trade fair”');
    expect((await within(dialog()).findByRole('alert')).textContent).toContain('someone deleted it');
    await waitFor(() => expect(rows()).toEqual(['Site closed Mar 1 – 5, 2027']));
  });

  it('has days and times in a time plan, in the plan’s zone', async () => {
    const shut = periodOut(3, { name: 'Pause', start: '2027-03-02T11:00:00Z', end: '2027-03-02T12:30:00Z' });
    const times = { unit: 'time', time_zone: 'Europe/Berlin', start: '2027-03-01T08:00:00Z' } as const;
    // In German, whose clock has 24 hours.
    const { api } = await open({ language: 'de', server: new PlanServer(times, [], [], [shut]) });
    await marked('Markierte Zeiträume', 'Mehr zu New website');
    expect(rows()).toEqual(['Pause 02.03.2027, 12:00–13:30 Uhr']);
    press('„Pause“ bearbeiten');
    expect(within(dialog()).getByText(/Europe\/Berlin/)).toBeTruthy();
    await setDayTime(dateIn(/^Bis/), '2027-03-02T14:00');
    press('Speichern');
    await screen.findByRole('dialog', { name: 'Markierte Zeiträume' });
    expect(operations(api)).toEqual([{ op: 'period.change', id: shut.id, end: '2027-03-02T13:00:00.000Z' }]);
  });

  it('without a connection keeps the change, and says so once it is there', async () => {
    const { api } = await open();
    let lost = true;
    api.route(CHANGES, (request) => {
      if (lost) throw new TypeError('Failed to fetch');
      const { id, operations: sent } = request.body as { id: string; operations: never[] };
      return json(api.server.change('u-alice', id, sent));
    });
    await marked();
    press('Edit “Site closed”');
    type(/^Name/, 'No work');
    press('Save');
    expect(await screen.findByText(/your change is kept and sent again/)).toBeTruthy();
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).disabled).toBe(true);
    lost = false;
    act(() => void window.dispatchEvent(new Event('online')));
    await screen.findByRole('dialog', { name: 'Marked periods' });
    expect(rows()).toContain('No work Mar 1 – 5, 2027');
    lost = true;
    press('Delete “Trade fair”');
    expect(await screen.findByText(/your change is kept and sent again/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Delete “No work”' }) as HTMLButtonElement).disabled).toBe(true);
    lost = false;
    act(() => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(rows()).toEqual(['No work Mar 1 – 5, 2027']));
    expect(within(dialog()).getByRole('status').textContent).toContain('“Trade fair” deleted.');
  });

  it('is there for an editor, and for nobody who can’t change the plan', async () => {
    const editor = await open({ server: plan([fair], { own_role: 'editor' }), make: false });
    await marked();
    editor.unmount();
    for (const overrides of [{ own_role: 'viewer' as const }, { archived: true }]) {
      const page = await open({ server: plan([fair], overrides), make: true });
      press('More for New website');
      await screen.findByRole('menu');
      expect(screen.queryByRole('menuitem', { name: 'Marked periods' })).toBeNull();
      page.unmount();
    }
  });
});

describe('the line over the list', () => {
  const line = () => document.querySelector<HTMLElement>('main [data-periods]');

  it('says them all, however far from the plan, with a button for those who may change them', async () => {
    const far = periodOut(4, { name: 'Jubilee', start: '2031-05-01', end: '2031-05-02' });
    await open({ server: plan([closed, fair, far]) });
    expect(plain(line()?.textContent)).toContain(
      'Marked periods: Trade fair Feb 18 – 24, 2027 · Site closed Mar 1 – 5, 2027 · Jubilee May 1, 2031',
    );
    press('Edit marked periods');
    expect(await screen.findByRole('dialog', { name: 'Marked periods' })).toBeTruthy();
  });

  it('is there for a viewer without the button, and not without periods', async () => {
    const viewer = await open({ server: plan([fair], { own_role: 'viewer' }) });
    expect(plain(line()?.textContent)).toBe('Marked periods: Trade fair Feb 18 – 24, 2027');
    viewer.unmount();
    await open({ server: plan([]) });
    expect(line()).toBeNull();
  });

  it('folds very many of them', async () => {
    await open({ server: plan(Array.from({ length: 30 }, (_, n) => periodOut(n, { name: `P${n}` }))) });
    expect(line()?.textContent).toContain('P0 ');
    expect(line()?.textContent).not.toContain('P29 ');
    press('Show all 30');
    expect(line()?.textContent).toContain('P29 ');
  });

  it('follows what somebody else changes', async () => {
    const { api } = await open();
    api.server.change('u-ben', 'theirs', [{ op: 'period.delete', id: fair.id }]);
    act(() => api.stream.heard(PLAN, { revision: api.server.plan.revision }));
    await waitFor(() => expect(plain(line()?.textContent)).toContain('Marked periods: Site closed Mar 1 – 5, 2027'));
  });
});

it('gives the chart each period with its color, or none for the chart’s own', async () => {
  const grey = periodOut(3, { name: 'Grey', color: '#546e7a', start: '2027-04-01', end: '2027-04-02' });
  await open({ server: plan([closed, fair, grey]) }, '');
  const chart = document.querySelector('os-gantt') as unknown as { periods: unknown };
  await waitFor(() =>
    expect(chart.periods).toEqual([
      { id: fair.id, name: 'Trade fair', color: '#c0392b', start: '2027-02-18', end: '2027-02-25' },
      { id: closed.id, name: 'Site closed', color: null, start: '2027-03-01', end: '2027-03-06' },
      { id: grey.id, name: 'Grey', color: '#546e7a', start: '2027-04-01', end: '2027-04-02' },
    ]),
  );
});

describe('the history', () => {
  const entry = (revision: number, more: Partial<HistoryEntry>): HistoryEntry => ({
    id: taskId(600 + revision),
    revision,
    created_at: '2027-03-01T10:00:00Z',
    kind: 'edit',
    undoes: null,
    user_id: null,
    user_name: 'Ben',
    own: false,
    tasks: [],
    task_count: 0,
    links: [],
    link_count: 0,
    periods: [],
    period_count: 0,
    plan: [],
    settings: [],
    ...more,
  });
  const values = (side: 'before' | 'after') =>
    [
      ['name', 'Trade fair'],
      ['color', '#c0392b'],
      ['start', '2027-02-18'],
      ['last_day', '2027-02-24'],
    ].map(([field = '', value]) => ({ field, before: null, after: null, [side]: value }));
  const history = [
    entry(3, { periods: [{ id: fair.id, name: 'Trade fair', change: 'deleted', fields: values('before') }] }),
    entry(2, {
      periods: [
        {
          id: fair.id,
          name: 'Trade fair',
          change: 'changed',
          fields: [
            { field: 'name', before: 'Fair', after: 'Trade fair' },
            { field: 'last_day', before: '2027-02-22', after: '2027-02-24' },
          ],
        },
      ],
      period_count: 3,
    }),
    entry(1, { periods: [{ id: fair.id, name: 'Trade fair', change: 'added', fields: values('after') }] }),
  ];

  it('says what became of them, with their days', async () => {
    await open({ history }, '&view=history');
    await screen.findByRole('heading', { level: 2, name: 'Monday, March 1, 2027' });
    const text = plain(document.querySelector('main')?.textContent);
    expect(text).toContain('Added the period “Trade fair”: Feb 18 – 24, 2027.');
    expect(text).toContain('Deleted the period “Trade fair”: Feb 18 – 24, 2027.');
    expect(text).toContain(
      'Changed the period “Trade fair”: name from “Fair” to “Trade fair”; last day from Feb 22, 2027 to Feb 24, 2027.',
    );
    expect(text).toContain('And 2 more marked periods.');
  });
});

it('says all of it in German', async () => {
  await open({ language: 'de', server: plan([fair], { settings: settingsOut({ words: { tasks: 'Schritte' } }) }) });
  expect(plain(document.querySelector('main [data-periods]')?.textContent)).toContain(
    'Markierte Zeiträume: Trade fair 18.–24.02.2027',
  );
  await marked('Markierte Zeiträume', 'Mehr zu New website');
  press('Zeitraum hinzufügen');
  expect(await screen.findByRole('dialog', { name: 'Zeitraum hinzufügen' })).toBeTruthy();
  expect(dateIn(/^Von/)).toBeTruthy();
  expect(dateIn(/^Bis/)).toBeTruthy();
});

it('says what refuses a change once its dialog was closed', async () => {
  const { api } = await open();
  let lost = true;
  api.route(CHANGES, () => {
    if (lost) throw new TypeError('Failed to fetch');
    return refused(409, 'products.gantt_archived');
  });
  await marked();
  press('Delete “Trade fair”');
  await screen.findByText(/your change is kept and sent again/);
  press('Close', document.querySelector('[role="dialog"] .actions') as HTMLElement);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  lost = false;
  act(() => void window.dispatchEvent(new Event('online')));
  expect((await screen.findByText(/“Trade fair” wasn’t saved/)).closest('[role="alert"]')).toBeTruthy();
});
