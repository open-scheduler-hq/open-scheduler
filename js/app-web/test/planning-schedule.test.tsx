/**
 * Resource planning's Schedule (M10 spec §7.2): the plan on the timeline with its utilization strip in percent, in the
 * plan's zone and words; the page's client and location selects over the filter panel's filter; drawing, which opens
 * Planning's own dialog for planners and does nothing for a team member; the open roles below it for planners.
 */
import {
  type Booking,
  type BookingAction,
  type Filter,
  messageLanguage,
  type Problem,
  weekStartDay,
} from '@open-scheduler/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanningData } from '../src/products/planning/data';
import { withWeekStart } from '../src/products/planning/schedule';
import type { planningRegistry } from '../src/products/planning/words';
import { page as onePage } from './admin';
import { chosen } from './controls';
import { json, refused } from './fake-api';
import { liveStream } from './leave';
import { MUNICH } from './people';
import {
  ACME,
  ALLOCATIONS,
  APOLLO,
  allocation,
  awayOn,
  BOREALIS,
  COSMOS,
  expectPlanningWords,
  GLOBEX,
  MEMBER,
  midnight,
  OPEN_ROLE,
  PLAN_STATE,
  PLANNER,
  PLANNING_WORKSPACE,
  type PlanningWorld,
  planningWorld,
  RESOURCES,
} from './planning';
import { expectSaysRefusals } from './refusals';
import { renderApp } from './render';

const seen: {
  props: Record<string, unknown>;
  reloads: number;
  /** The bookings the page had the timeline open in its own form. */
  opened: string[];
  roles: { data: PlanningData; reload(): void } | null;
} = { props: {}, reloads: 0, opened: [], roles: null };

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return {
    Timeline: (props: Record<string, unknown>) => {
      seen.props = props;
      // React 19 hands a function component its `ref` as a prop: the page reads the timeline again through it.
      const ref = props.ref as { current: unknown } | null | undefined;
      if (ref && typeof ref === 'object') {
        ref.current = {
          reload: async () => {
            seen.reloads += 1;
          },
          openBooking: (id: string) => {
            seen.opened.push(id);
          },
        };
      }
      return <div data-testid="timeline" />;
    },
    BookingList: view('list'),
    BookingForm: view('form'),
    Balances: view('balances'),
  };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));
vi.mock('../src/products/planning/open-roles', () => ({
  OpenRoles: (props: { data: PlanningData; reload(): void }) => {
    seen.roles = props;
    return <section data-testid="open-roles" />;
  },
}));

beforeEach(() => {
  seen.props = {};
  seen.reloads = 0;
  seen.opened = [];
  seen.roles = null;
  window.localStorage.clear();
});

const filterNow = () => (seen.props.filter ?? null) as Filter | null;

/** What the filter panel does when someone changes it there. */
function panel(filter: Filter) {
  act(() =>
    (seen.props.onFilterChange as (event: Event) => void)(new CustomEvent('os-filter-change', { detail: { filter } })),
  );
}

/** What the timeline does when someone draws on it. */
function draw(person: string, start: string, end: string) {
  const event = new CustomEvent('os-new-booking', {
    cancelable: true,
    detail: { resources: [person], start: new Date(start), end: new Date(end) },
  });
  act(() => (seen.props.onNewBooking as (event: Event) => void)(event));
  return event;
}

const select = (name: string) => screen.getByLabelText(name) as HTMLSelectElement;

describe('the timeline', () => {
  it('shows the plan with a utilization strip in percent, in the plan’s zone and words, at the day asked', async () => {
    renderApp('/o/a/planning?date=2027-03-08', planningWorld({ held: PLANNER }));
    await screen.findByTestId('timeline');
    expect(seen.props).toMatchObject({
      workspace: PLANNING_WORKSPACE,
      utilization: 'percent',
      timeZone: 'Europe/Berlin',
      view: 'month',
      date: '2027-03-08',
    });
    const words = (seen.props.registry as ReturnType<typeof planningRegistry>).list('messages');
    expect(words.some((item) => item.id === 'app.planning.words.en')).toBe(true);
    await screen.findByRole('option', { name: 'Munich' });
    expectPlanningWords(document.body, 'en');
  });

  it.each([
    ['en', 1, 1],
    ['de', 7, 0],
  ] as const)(
    'in %s, starts its weeks on the plan’s first day (%i), whatever the language’s',
    async (language, first, day) => {
      renderApp(
        '/o/a/planning',
        planningWorld({
          held: PLANNER,
          language,
          plan: { workspace: { ...PLAN_STATE.workspace, week_start: first } },
        }),
      );
      await screen.findByTestId('timeline');
      const locale = seen.props.locale as string;
      expect(weekStartDay(locale)).toBe(day); // Bryntum's count: 0 Sunday, 1 Monday
      expect(messageLanguage(locale)).toBe(language);
    },
  );

  it('keeps the scale and the day it shows in the address', async () => {
    const view = renderApp('/o/a/planning', planningWorld({ held: PLANNER }));
    await screen.findByTestId('timeline');
    act(() =>
      (seen.props.onViewChange as (event: unknown) => void)(
        new CustomEvent('os-view-change', { detail: { view: 'week', date: '2027-05-03' } }),
      ),
    );
    await waitFor(() => expect(view.location()).toBe('/o/a/planning?scale=week&date=2027-05-03'));
    expect(seen.props).toMatchObject({ view: 'week', date: '2027-05-03' });
  });

  it('speaks Planning’s words in German too', async () => {
    renderApp('/o/a/planning', planningWorld({ held: PLANNER, language: 'de' }));
    await screen.findByTestId('timeline');
    expect(await screen.findByLabelText('Kunde')).toBeTruthy();
    await screen.findByRole('option', { name: 'Munich' });
    expectPlanningWords(document.body, 'de');
  });

  it('says a refusal of a move on the timeline as a sentence', async () => {
    renderApp('/o/a/planning', planningWorld({ held: PLANNER }));
    await screen.findByTestId('timeline');
    const problem = { status: 422, code: 'booking.over_capacity' } as Problem;
    const detail = { problem, message: 'Over 100% on those days.' };
    const event = new CustomEvent('os-booking-rejected', { cancelable: true, detail });
    act(() => void (seen.props.onBookingRejected as (event: Event) => unknown)(event));
    expect(event.defaultPrevented).toBe(true); // the timeline doesn't say it too
    expect((await screen.findByRole('alert')).textContent).toBe('Over 100% on those days.');
  });

  it('says each refusal anew, and a failed read until the next that works', async () => {
    renderApp('/o/a/planning', planningWorld({ held: PLANNER }));
    await screen.findByTestId('timeline');
    await expectSaysRefusals(() => seen.props);
  });
});

describe('withWeekStart', () => {
  it('writes the plan’s first day into the tag, keeping its other keywords; the pseudo-locale and nonsense as they are', () => {
    expect(withWeekStart('en', 1)).toBe('en-u-fw-mon');
    expect(withWeekStart('de-DE-u-nu-latn', 7)).toBe('de-DE-u-fw-sun-nu-latn');
    expect(withWeekStart('en-GB-u-fw-mon', 6)).toBe('en-GB-u-fw-sat');
    expect(weekStartDay(withWeekStart('en-US', 3))).toBe(3);
    expect(withWeekStart('en-XA', 1)).toBe('en-XA');
    expect(withWeekStart('en', 0)).toBe('en');
  });
});

describe('the client and location selects', () => {
  it('show a client’s projects only, the projects of no client, or all of them', async () => {
    renderApp('/o/a/planning', planningWorld({ held: PLANNER }));
    await screen.findByTestId('timeline');
    const client = select('Client');
    expect([...client.options].map((option) => option.textContent)).toEqual([
      'All clients',
      'Acme',
      'Globex',
      'No client',
    ]);
    fireEvent.change(client, { target: { value: 'c-acme' } });
    expect(filterNow()).toEqual({ bookingTypes: [APOLLO.id] });
    fireEvent.change(select('Client'), { target: { value: 'c-globex' } });
    expect(filterNow()).toEqual({ bookingTypes: [BOREALIS.id] });
    fireEvent.change(select('Client'), { target: { value: '-' } });
    expect(filterNow()).toEqual({ bookingTypes: [COSMOS.id] });
    fireEvent.change(select('Client'), { target: { value: '' } });
    expect(filterNow()).toEqual({});
  });

  it('list only the clients that have projects, and "No client" only while a project has none', async () => {
    const initech = { id: 'c-initech', name: 'Initech', color: '#22c55e' };
    renderApp(
      '/o/a/planning',
      planningWorld({
        held: PLANNER,
        plan: { clients: [ACME, GLOBEX, initech], projects: PLAN_STATE.projects.filter((item) => item.client_id) },
      }),
    );
    await screen.findByTestId('timeline');
    expect([...select('Client').options].map((option) => option.textContent)).toEqual([
      'All clients',
      'Acme',
      'Globex',
    ]);
    // No projects chosen in the panel is neither the client without projects nor the projects of none.
    panel({ bookingTypes: [] });
    expect(select('Client').value).toBe('*');
    expect(select('Client').selectedOptions[0]?.textContent).toBe('Projects chosen in the filter');
  });

  it('keep what the filter panel chose, and follow it', async () => {
    renderApp('/o/a/planning', planningWorld({ held: PLANNER }));
    await screen.findByTestId('timeline');
    await screen.findByRole('option', { name: 'Munich' });
    panel({ fields: { team: ['engineering'] }, hideTentative: true });
    fireEvent.change(select('Location'), { target: { value: MUNICH } });
    expect(filterNow()).toEqual({ fields: { team: ['engineering'], location: [MUNICH] }, hideTentative: true });
    fireEvent.change(select('Client'), { target: { value: 'c-acme' } });
    expect(filterNow()).toEqual({
      fields: { team: ['engineering'], location: [MUNICH] },
      hideTentative: true,
      bookingTypes: [APOLLO.id],
    });
    fireEvent.change(select('Location'), { target: { value: '' } });
    expect(filterNow()).toEqual({ fields: { team: ['engineering'] }, hideTentative: true, bookingTypes: [APOLLO.id] });

    // Projects chosen in the panel: the client whose projects they are, or neither a client nor all of them.
    panel({ bookingTypes: [BOREALIS.id] });
    expect(select('Client').value).toBe('c-globex');
    expect(select('Location').value).toBe('');
    panel({ bookingTypes: [APOLLO.id, BOREALIS.id] });
    expect(select('Client').value).toBe('*');
    expect(select('Client').selectedOptions[0]?.textContent).toBe('Projects chosen in the filter');
    panel({});
    expect(select('Client').value).toBe('');
  });

  it('say that filtering people by team, job role, skills or location hides the open roles', async () => {
    renderApp('/o/a/planning', planningWorld({ held: PLANNER }));
    await screen.findByTestId('timeline');
    const hint = /Open roles have no team, job role, skills or location/;
    expect(screen.queryByText(hint)).toBeNull();
    panel({ bookingTypes: [APOLLO.id], text: 'Ali' });
    expect(screen.queryByText(hint)).toBeNull();
    for (const key of ['team', 'job_role', 'skills']) {
      panel({ fields: { [key]: ['x'] } });
      expect(screen.getByText(hint)).toBeTruthy();
    }
    panel({});
    await screen.findByRole('option', { name: 'Munich' });
    fireEvent.change(select('Location'), { target: { value: MUNICH } });
    expect(screen.getByText(hint)).toBeTruthy();
  });
});

describe('drawing', () => {
  it('does nothing for a team member, who sees no open roles to manage either', async () => {
    const api = planningWorld({ held: MEMBER });
    renderApp('/o/a/planning', api);
    await screen.findByTestId('timeline');
    expect(draw('p-cleo', midnight('2027-03-15'), midnight('2027-03-18')).defaultPrevented).toBe(true);
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('open-roles')).toBeNull();
    expectPlanningWords(document.body, 'en');
  });

  it('opens Planning’s dialog for a planner, with the person and the days drawn', async () => {
    renderApp('/o/a/planning', planningWorld({ held: PLANNER }));
    await screen.findByTestId('timeline');
    expect(draw('p-cleo', midnight('2027-03-15'), midnight('2027-03-18')).defaultPrevented).toBe(true);
    const dialog = within(await screen.findByRole('dialog', { name: 'New allocation' }));
    expect(dialog.getByText(/^For Cleo/)).toBeTruthy();
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('2027-03-15');
    expect((dialog.getByLabelText('Last day') as HTMLInputElement).value).toBe('2027-03-17');
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('takes a double click as that one day, and an open role as itself', async () => {
    renderApp('/o/a/planning', planningWorld({ held: PLANNER }));
    await screen.findByTestId('timeline');
    draw(OPEN_ROLE.id, midnight('2027-03-16'), midnight('2027-03-16'));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/^For the open role Senior designer/)).toBeTruthy();
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('2027-03-16');
    expect((dialog.getByLabelText('Last day') as HTMLInputElement).value).toBe('2027-03-16');
  });

  it('says it is still reading the people when drawn before them, and opens the dialog once they are read', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const api = planningWorld({
      held: PLANNER,
      more: {
        'GET /api/v1/resources': async (request) => {
          const type = request.query.get('resource_type_id');
          if (type) await held;
          return onePage(RESOURCES.filter((resource) => resource.resource_type_id === type));
        },
      },
    });
    renderApp('/o/a/planning', api);
    await screen.findByTestId('timeline');
    draw('p-cleo', midnight('2027-03-15'), midnight('2027-03-18'));
    expect(await screen.findByText('Still reading the people…')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    release();
    const dialog = within(await screen.findByRole('dialog', { name: 'New allocation' }));
    expect(dialog.getByText(/^For Cleo/)).toBeTruthy();
    expect(screen.queryByText('Still reading the people…')).toBeNull();
  });

  it('says why it can’t allocate when the people can’t be read, and reads them again', async () => {
    let fail = true;
    const api = planningWorld({
      held: PLANNER,
      more: {
        'GET /api/v1/resources': (request) => {
          const type = request.query.get('resource_type_id');
          if (type && fail) return refused(404, 'not_found');
          return onePage(RESOURCES.filter((resource) => resource.resource_type_id === type));
        },
      },
    });
    renderApp('/o/a/planning', api);
    await screen.findByTestId('timeline');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/^The people couldn’t be loaded, so you can’t plan anyone yet\. ./);
    draw('p-cleo', midnight('2027-03-15'), midnight('2027-03-18'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('alert')).toBe(alert);
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    draw('p-cleo', midnight('2027-03-15'), midnight('2027-03-18'));
    expect(await screen.findByRole('dialog', { name: 'New allocation' })).toBeTruthy();
  });

  it('says that only people and open roles can be planned when drawn on anything else', async () => {
    renderApp('/o/a/planning', planningWorld({ held: PLANNER }));
    await screen.findByTestId('timeline');
    await waitFor(() => expect(screen.queryByText('Still reading the people…')).toBeNull());
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    draw('r-room', midnight('2027-03-15'), midnight('2027-03-18'));
    expect(await screen.findByText('Only people and open roles can be planned.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says what was allocated once it is saved, and reads the timeline again', async () => {
    const saved = allocation('p-cleo', APOLLO.id, '2027-03-15', '2027-03-18', 4, { id: 'a-new' });
    const api = planningWorld({
      held: PLANNER,
      more: {
        'POST /api/v1/bookings': (request) =>
          json({ ...saved, warnings: [], usage: [] }, request.query.get('dry_run') === 'true' ? 200 : 201),
      },
    });
    renderApp('/o/a/planning', api);
    await screen.findByTestId('timeline');
    draw('p-cleo', midnight('2027-03-15'), midnight('2027-03-18'));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Allocate' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Cleo is planned on Apollo.')).toBeTruthy();
    expect(seen.reloads).toBe(1);
  });
});

describe('“New allocation” beside the title', () => {
  const button = () => screen.queryByRole('button', { name: 'New allocation' });
  const HINT = 'Draw days on a person’s row to plan them, or choose “New allocation”.';

  it('opens Planning’s dialog for a planner, who chooses the person and the days', async () => {
    const saved = allocation('p-cleo', APOLLO.id, '2027-03-15', '2027-03-18', 4, { id: 'a-new' });
    const api = planningWorld({
      held: PLANNER,
      more: {
        'POST /api/v1/bookings': (request) =>
          json({ ...saved, warnings: [], usage: [] }, request.query.get('dry_run') === 'true' ? 200 : 201),
      },
    });
    renderApp('/o/a/planning', api);
    await screen.findByTestId('timeline');
    expect(screen.getByText(HINT)).toBeTruthy();
    fireEvent.click(button() as HTMLElement);
    const dialog = within(await screen.findByRole('dialog', { name: 'New allocation' }));
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('');
    expect((dialog.getByLabelText('Last day') as HTMLInputElement).value).toBe('');
    fireEvent.change(dialog.getByLabelText('Person'), { target: { value: 'p-cleo' } });
    fireEvent.change(dialog.getByLabelText('First day'), { target: { value: '2027-03-15' } });
    fireEvent.change(dialog.getByLabelText('Last day'), { target: { value: '2027-03-17' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Allocate' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Cleo is planned on Apollo.')).toBeTruthy();
    expect(seen.reloads).toBe(1);
    expectPlanningWords(document.body, 'en');
  });

  it('isn’t there for a team member, nor its hint', async () => {
    renderApp('/o/a/planning', planningWorld({ held: MEMBER }));
    await screen.findByTestId('timeline');
    expect(button()).toBeNull();
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it('pressed before the people are read, opens once they are', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const api = planningWorld({
      held: PLANNER,
      more: {
        'GET /api/v1/resources': async (request) => {
          const type = request.query.get('resource_type_id');
          if (type) await held;
          return onePage(RESOURCES.filter((resource) => resource.resource_type_id === type));
        },
      },
    });
    renderApp('/o/a/planning', api);
    await screen.findByTestId('timeline');
    fireEvent.click(button() as HTMLElement);
    expect(await screen.findByText('Still reading the people…')).toBeTruthy();
    release();
    expect(await screen.findByRole('dialog', { name: 'New allocation' })).toBeTruthy();
    expect(screen.queryByText('Still reading the people…')).toBeNull();
  });

  it('pressed where the people couldn’t be read, reads them again and opens', async () => {
    let fail = true;
    const api = planningWorld({
      held: PLANNER,
      more: {
        'GET /api/v1/resources': (request) => {
          const type = request.query.get('resource_type_id');
          if (type && fail) return refused(404, 'not_found');
          return onePage(RESOURCES.filter((resource) => resource.resource_type_id === type));
        },
      },
    });
    renderApp('/o/a/planning', api);
    await screen.findByRole('alert');
    fail = false;
    fireEvent.click(button() as HTMLElement);
    expect(await screen.findByRole('dialog', { name: 'New allocation' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('opening an allocation', () => {
  const ALL: BookingAction[] = ['update', 'delete', 'cancel'];
  const [APOLLOS] = ALLOCATIONS as [Booking, ...Booking[]];

  /** What the timeline tells the page: a mouse's click, or (`open`) that it is about to open its own form. */
  function tell(
    kind: 'click' | 'open',
    booking: Booking,
    allowed: readonly BookingAction[] = ALL,
    element = document.createElement('div'),
  ) {
    const [name, prop] =
      kind === 'click' ? ['os-booking-click', 'onBookingClick'] : ['os-open-booking', 'onOpenBooking'];
    const event = new CustomEvent(name, { cancelable: kind === 'open', detail: { booking, allowed } });
    const told = (sent: Event) => (seen.props[prop] as (event: Event) => void)(sent);
    element.addEventListener(name, told, { once: true });
    act(() => void element.dispatchEvent(event));
    return event;
  }

  async function schedule(options: PlanningWorld = {}) {
    const api = planningWorld({ held: PLANNER, ...options });
    renderApp('/o/a/planning', api);
    await screen.findByTestId('timeline');
    return api;
  }

  it.each(['click', 'open'] as const)('takes one from the timeline into Planning’s form: %s', async (kind) => {
    await schedule();
    const event = tell(kind, APOLLOS);
    const dialog = within(await screen.findByRole('dialog', { name: 'Change allocation' }));
    expect(event.defaultPrevented).toBe(kind === 'open');
    expect(seen.opened).toEqual([]);
    expect(chosen(dialog.getByLabelText('Person'))).toBe('Alice');
    expect(chosen(dialog.getByLabelText('Project'))).toBe('Apollo');
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a double click, which tells of its first click too, opens it once', async () => {
    await schedule();
    tell('click', APOLLOS);
    const dialog = await screen.findByRole('dialog', { name: 'Change allocation' });
    fireEvent.change(within(dialog).getByLabelText('Hours a day'), { target: { value: '3' } });
    tell('open', APOLLOS);
    expect(screen.getAllByRole('dialog')).toEqual([dialog]);
    expect((within(dialog).getByLabelText('Hours a day') as HTMLInputElement).value).toBe('3');
  });

  it('takes no part of the form for the second click of a double click, which opened it with its first', async () => {
    await schedule();
    tell('click', APOLLOS);
    const dialog = within(await screen.findByRole('dialog'));
    const percent = dialog.getByRole('button', { name: 'In percent' });
    const press = (detail: number) => {
      const kept = fireEvent.mouseDown(percent, { detail });
      fireEvent.click(percent, { detail });
      return kept;
    };
    expect(press(2)).toBe(false);
    expect(percent.getAttribute('aria-pressed')).toBe('false');
    expect(press(1)).toBe(true);
    expect(percent.getAttribute('aria-pressed')).toBe('true');
  });

  it('gives the focus back to the bar on Escape', async () => {
    await schedule();
    const element = document.body.appendChild(document.createElement('div'));
    const bar = document.createElement('button');
    element.attachShadow({ mode: 'open' }).append(bar);
    for (const kind of ['click', 'open'] as const) {
      bar.focus();
      tell(kind, APOLLOS, ALL, element);
      const dialog = await screen.findByRole('dialog');
      await waitFor(() => expect(element.shadowRoot?.activeElement).not.toBe(bar));
      fireEvent.keyDown(dialog, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(element.shadowRoot?.activeElement).toBe(bar);
    }
    element.remove();
  });

  it('leaves the timeline’s own form one of several people, a repeating one, and what the reader may not change', async () => {
    await schedule();
    const both = { ...APOLLOS, resources: [...APOLLOS.resources, { resource_id: 'p-dan', amount: 2 }] };
    const weekly = { ...APOLLOS, id: 'a-weekly', series_id: 's-1' };
    for (const [booking, allowed] of [
      [both, ALL],
      [weekly, ALL],
      [{ ...APOLLOS, booking_type_id: 'bt-of-another-kind' }, ALL],
      [APOLLOS, []],
    ] as const) {
      expect(tell('open', booking, allowed).defaultPrevented).toBe(false);
      seen.opened = [];
      tell('click', booking, allowed);
      expect(seen.opened).toEqual([booking.id]);
    }
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says what became of it, and reads the timeline again', async () => {
    const api = await schedule({
      more: {
        'PATCH /api/v1/bookings/{booking_id}': () => json({ ...APOLLOS, warnings: [], usage: [] }),
        'DELETE /api/v1/bookings/{booking_id}': () => new Response(null, { status: 204 }),
      },
    });
    tell('click', APOLLOS);
    let dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Hours a day'), { target: { value: '3' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Changes saved: Alice on Apollo.')).toBeTruthy();
    expect(seen.reloads).toBe(1);

    tell('click', APOLLOS);
    dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Remove allocation' }));
    expect(dialog.getByText('Alice is then no longer planned on Apollo on these days.')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Yes, remove it' }));
    expect(await screen.findByText('Removed: Alice on Apollo.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seen.reloads).toBe(2);
    const removed = api.requests.find((request) => request.method === 'DELETE');
    expect(removed?.params.booking_id).toBe(APOLLOS.id);
    expect(removed?.headers.get('If-Match')).toBe('"1"');
  });
});

describe('an allocation moved on the timeline', () => {
  const warnings = [
    {
      code: 'booking.over_capacity',
      params: {
        resource_id: 'p-alice',
        start: midnight('2027-03-15'),
        end: midnight('2027-03-17'),
        load: 12,
        capacity: 8,
      },
      overridden: false,
    },
  ];
  const [APOLLOS] = ALLOCATIONS as [Booking, ...Booking[]];
  const saved = (warned: typeof warnings) =>
    act(() =>
      (seen.props.onBookingSaved as (event: Event) => void)(
        new CustomEvent('os-booking-saved', { detail: { booking: APOLLOS, warnings: warned, created: false } }),
      ),
    );

  it('to days the person is away: the page says who and when, beside the timeline’s own warning', async () => {
    const more = {
      'GET /api/v1/workspaces/{workspace_id}/utilization': awayOn('p-alice', ['2027-03-15', '2027-03-16']),
    };
    renderApp('/o/a/planning', planningWorld({ held: PLANNER, more }));
    await screen.findByTestId('timeline');
    saved(warnings);
    const said = 'Alice is away on planned days: Mar 15 – 16, 2027.';
    expect(await screen.findByText(said)).toBeTruthy();
    // Moved on to days they are there: it no longer holds.
    saved([]);
    await waitFor(() => expect(screen.queryByText(said)).toBeNull());
  });

  it('to days over 100% with the person there: the timeline’s warning says it all', async () => {
    let reads = 0;
    const days = awayOn('p-alice', []);
    const more: PlanningWorld['more'] = {
      'GET /api/v1/workspaces/{workspace_id}/utilization': (request) => {
        reads += 1;
        return days(request);
      },
    };
    renderApp('/o/a/planning', planningWorld({ held: PLANNER, more }));
    await screen.findByTestId('timeline');
    saved(warnings);
    await waitFor(() => expect(reads).toBe(1));
    expect(screen.queryByText(/is away/)).toBeNull();
  });

  it('before the people are read: the page asks for the days once it knows who they are, not twice', async () => {
    let reads = 0;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const days = awayOn('p-alice', ['2027-03-15', '2027-03-16']);
    const more: PlanningWorld['more'] = {
      'GET /api/v1/workspaces/{workspace_id}/utilization': (request) => {
        reads += 1;
        return days(request);
      },
      'GET /api/v1/resources': async (request) => {
        if (request.query.has('user_id')) return onePage([]);
        await held;
        return onePage(RESOURCES);
      },
    };
    renderApp('/o/a/planning', planningWorld({ held: PLANNER, more }));
    await screen.findByTestId('timeline');
    saved(warnings);
    release();
    expect(await screen.findByText('Alice is away on planned days: Mar 15 – 16, 2027.')).toBeTruthy();
    expect(reads).toBe(1);
  });
});

describe('the open roles', () => {
  it('are below the timeline for planners; reading them again reads the plan and the timeline', async () => {
    const api = planningWorld({ held: PLANNER });
    renderApp('/o/a/planning', api);
    await screen.findByTestId('open-roles');
    expect(seen.roles?.data.workspace).toBe(PLANNING_WORKSPACE);
    const reads = () => api.requests.filter((request) => request.path === '/api/v1/plugins/products/planning').length;
    const before = reads();
    act(() => seen.roles?.reload());
    await waitFor(() => expect(reads()).toBe(before + 1));
    expect(seen.reloads).toBe(1);
  });
});

describe('with nobody in People yet', () => {
  /** No one in People and no open role, unless `people` and `plan` say otherwise. */
  const nobody = (options: PlanningWorld = {}, people = () => [] as typeof RESOURCES) =>
    planningWorld({
      own: [],
      ...options,
      plan: { roles: [], ...options.plan },
      more: {
        'GET /api/v1/resources': (request) => onePage(request.query.has('user_id') ? [] : people()),
        'GET /api/v1/plugins/products/directory': () =>
          json({ ready: true, can: options.held === PLANNER ? ['products.people_write'] : [] }),
        ...options.more,
      },
    });
  const main = () => within(screen.getByRole('main'));

  it('says what will be here and how to add people, in place of the plan, over the open roles', async () => {
    renderApp('/o/a/planning', nobody({ held: PLANNER }));
    expect(await screen.findByText('No one is in People yet.')).toBeTruthy();
    expect(main().getByText('Add the people who work here to see who works on what and when.')).toBeTruthy();
    const add = await screen.findByRole('link', { name: 'Add a person' });
    expect(add.getAttribute('href')).toBe('/o/a/people/new');
    expect(main().getByRole('link', { name: 'Import CSV' }).getAttribute('href')).toBe('/o/a/people/import');
    expect(screen.queryByTestId('timeline')).toBeNull();
    expect(screen.queryByLabelText('Client')).toBeNull();
    expect(screen.getByTestId('open-roles')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New allocation' })).toBeNull();
    expect(screen.queryByText(/^Draw days on a person’s row/)).toBeNull();
    expectPlanningWords(screen.getByRole('main'), 'en');
  });

  it.each([
    [
      'en',
      'No one is in People yet.',
      'Once a people manager has added the people who work here, this plan shows who works on what and when.',
    ],
    [
      'de',
      'Unter „Personen“ ist noch niemand eingetragen.',
      'Sobald Personalverantwortliche die Personen hinzugefügt haben, die hier arbeiten, zeigt dieser Plan, wer wann woran arbeitet.',
    ],
  ] as const)('says in %s who adds them to someone who may not', async (language, title, text) => {
    renderApp('/o/a/planning', nobody({ language }));
    expect(await screen.findByText(title)).toBeTruthy();
    expect(main().getByText(text)).toBeTruthy();
    expect(main().queryAllByRole('link')).toEqual([]);
    expect(main().queryAllByRole('button')).toEqual([]);
    expectPlanningWords(screen.getByRole('main'), language);
  });

  it('shows no timeline before it knows, and the timeline as soon as someone is added elsewhere', async () => {
    const stream = liveStream();
    let people: typeof RESOURCES = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const api = nobody({
      held: PLANNER,
      more: {
        'GET /api/v1/workspaces/{workspace_id}/stream': stream.handler,
        'GET /api/v1/resources': async (request) => {
          if (request.query.has('user_id')) return onePage([]);
          await held;
          return onePage(people);
        },
      },
    });
    renderApp('/o/a/planning', api);
    const openRoles = await screen.findByTestId('open-roles');
    expect(screen.queryByTestId('timeline')).toBeNull();
    expect(screen.queryByText('No one is in People yet.')).toBeNull();
    release();
    await screen.findByText('No one is in People yet.');
    await waitFor(() => expect(stream.followers()).toBe(1));
    people = RESOURCES;
    act(() => stream.change());
    expect(await screen.findByTestId('timeline')).toBeTruthy();
    expect(screen.queryByText('No one is in People yet.')).toBeNull();
    // The same section all along: a role being typed there stays, and so does what it said.
    expect(screen.getByTestId('open-roles')).toBe(openRoles);
  });

  it('shows the timeline once there is an open role, or when the people can’t be read', async () => {
    const { unmount } = renderApp('/o/a/planning', nobody({ held: PLANNER, plan: { roles: PLAN_STATE.roles } }));
    await screen.findByTestId('timeline');
    expect(screen.queryByText('No one is in People yet.')).toBeNull();
    unmount();
    renderApp(
      '/o/a/planning',
      nobody({
        held: PLANNER,
        more: {
          'GET /api/v1/resources': (request) =>
            request.query.has('user_id') ? onePage([]) : refused(404, 'not_found'),
        },
      }),
    );
    await screen.findByTestId('timeline');
    expect((await screen.findByRole('alert')).textContent).toMatch(/^The people couldn’t be loaded/);
  });

  it('keeps the timeline while the people are read again, and says so once nobody is there', async () => {
    let answer: (response: Response) => void = () => undefined;
    let reads = 0;
    const api = nobody({
      held: PLANNER,
      more: {
        'GET /api/v1/resources': (request) => {
          if (request.query.has('user_id')) return onePage([]);
          reads += 1;
          return reads === 1
            ? refused(404, 'not_found')
            : new Promise<Response>((resolve) => {
                answer = resolve;
              });
        },
      },
    });
    renderApp('/o/a/planning', api);
    const again = await screen.findByRole('button', { name: 'Try again' });
    const timeline = screen.getByTestId('timeline');
    fireEvent.click(again);
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.getByTestId('timeline')).toBe(timeline);
    act(() => answer(refused(404, 'not_found')));
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(reads).toBe(3));
    expect(screen.getByTestId('timeline')).toBe(timeline);
    act(() => answer(onePage([])));
    expect(await screen.findByText('No one is in People yet.')).toBeTruthy();
    expect(screen.queryByTestId('timeline')).toBeNull();
  });

  it('says who adds people only once it knows whether the reader may', async () => {
    let answer: (response: Response) => void = () => undefined;
    let read = false;
    const api = nobody({
      held: PLANNER,
      more: {
        'GET /api/v1/resources': (request) => {
          read ||= !request.query.has('user_id');
          return onePage([]);
        },
        'GET /api/v1/plugins/products/directory': () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      },
    });
    renderApp('/o/a/planning', api);
    await screen.findByTestId('open-roles');
    await waitFor(() => expect(read).toBe(true));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(main().queryByText(/^Once a people manager has added/)).toBeNull();
    act(() => answer(json({ ready: true, can: ['products.people_write'] })));
    expect(await screen.findByRole('link', { name: 'Add a person' })).toBeTruthy();
    expect(main().queryByText(/^Once a people manager has added/)).toBeNull();
  });
});
