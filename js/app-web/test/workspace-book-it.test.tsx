/**
 * "Describe it" on a workspace's page (M9 part C): the field shows when the organization's AI books; a draft
 * opens the booking form with it and a line written from it; a question shows its choices, each sent back with the
 * text. The views and the form are mocked: the form's own handling of a draft is the elements' tests' and e2e's.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiProposeOut } from '../src/api/types';
import { draftLine, withChoice } from '../src/pages/book-it';
import { addSheet, removeSheets } from './css';
import { json, refused } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

const seen = vi.hoisted(() => ({ props: {} as Record<string, Record<string, unknown>> }));

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => (props: Record<string, unknown>) => {
    seen.props[name] = props;
    return <div data-testid={name} />;
  };
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div /> }));

const workspace = {
  id: 'w-1',
  name: 'Team',
  time_zone: 'Europe/Berlin',
  description: null,
  metadata: {},
  external_id: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

function proposal(changes: Partial<NonNullable<AiProposeOut['draft']>> = {}, granularity = 'half_day'): AiProposeOut {
  return {
    draft: {
      booking_type_id: 't-1',
      resources: [{ resource_id: 'r-anna' }],
      start: '2026-12-23T00:00:00+01:00',
      end: '2027-01-03T00:00:00+01:00',
      description: null,
      fields: {},
      tentative: false,
      rule: null,
      ...changes,
    },
    labels: { booking_type: 'Vacation', granularity, resources: { 'r-anna': 'Anna Schmidt' } },
    check: { ok: true, warnings: [], usage: [], errors: [] },
    question: null,
    choices: [],
    usage: { input_tokens: 1, output_tokens: 1 },
  };
}

function api(booking: boolean, answer: (body: unknown) => Response, session = sessionOut()) {
  return apiFor(session, undefined, {
    'GET /api/v1/workspaces/{workspace_id}': () => json(workspace),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/plugins/ai/status': () => json({ setup: false, booking, mcp: false }),
    'POST /api/v1/plugins/ai/bookings/propose': (request) => answer(request.body),
  });
}

beforeEach(() => {
  seen.props = {};
  window.localStorage.clear();
});

async function say(text: string) {
  const field = await screen.findByLabelText('Describe a booking');
  fireEvent.change(field, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Go' }));
}

describe('how “Describe a booking” is laid out', () => {
  afterEach(removeSheets);

  it('has its field and "Go" on one line, and keeps an empty status line shown, as a live region must be', async () => {
    addSheet();
    renderApp(
      '/o/a/w/w-1',
      api(true, () => json(proposal())),
    );
    const form = (await screen.findByLabelText('Describe a booking')).closest('form') as HTMLElement;
    expect(within(form).getByRole('button', { name: 'Go' })).toBeTruthy();
    expect(getComputedStyle(form).display).toBe('flex');
    const status = form.parentElement?.querySelector('[role="status"]') as Element;
    expect(status.textContent).toBe('');
    expect(getComputedStyle(status).display).not.toBe('none');
    expect(getComputedStyle(status).marginTop).toBe('0px');
  });
});

describe('Describe it', () => {
  it('shows only when the organization’s AI books', async () => {
    renderApp(
      '/o/a/w/w-1',
      api(false, () => json(proposal())),
    );
    await screen.findByTestId('timeline');
    expect(screen.queryByLabelText('Describe a booking')).toBeNull();
  });

  it('posts the text in the page’s language and opens the form with the draft as it is, and its line', async () => {
    const sent: unknown[] = [];
    const answer = proposal();
    renderApp(
      '/o/a/w/w-1',
      api(true, (body) => {
        sent.push(body);
        return json(answer);
      }),
    );
    await say("  I'm off Dec 23 – Jan 2 ");
    await screen.findByTestId('form');
    expect(sent).toEqual([{ workspace_id: 'w-1', text: "I'm off Dec 23 – Jan 2", locale: 'en' }]);
    expect(seen.props.form?.draft).toEqual(answer.draft);
    expect(screen.getByText('Anna Schmidt: Vacation, December 23 – January 2')).toBeTruthy();
  });

  it('shows a question’s choices, and sends a choice back after the text', async () => {
    const sent: unknown[] = [];
    const question = {
      ...proposal(),
      draft: null,
      labels: null,
      check: null,
      question: 'Which room?',
      choices: [{ label: 'Big room', text: 'the big room' }],
    };
    renderApp(
      '/o/a/w/w-1',
      api(true, (body) => {
        sent.push(body);
        return json(sent.length === 1 ? question : proposal());
      }),
    );
    await say('book the room');
    fireEvent.click(await screen.findByRole('button', { name: 'Big room' }));
    await screen.findByTestId('form');
    expect(sent[1]).toEqual({ workspace_id: 'w-1', text: 'book the room\nthe big room', locale: 'en' });
  });

  it('says a refusal’s sentence, and hides when the AI is off', async () => {
    let code = 'ai.throttled';
    renderApp(
      '/o/a/w/w-1',
      api(true, () => refused(code === 'ai.throttled' ? 429 : 409, code)),
    );
    await say('tomorrow');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Too many AI requests/);
    code = 'ai.not_configured';
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    await waitFor(() => expect(screen.queryByLabelText('Describe a booking')).toBeNull());
  });

  it('says the server’s own question, its sentence for the reason', async () => {
    const params = { reason: 'time', text: 'The AI couldn’t tell when; give the dates.' };
    renderApp(
      '/o/a/w/w-1',
      api(true, () => refused(422, 'ai.booking_unclear', { params })),
    );
    await say('whenever');
    expect((await screen.findByRole('alert')).textContent).toBe('The AI couldn’t tell when; give the dates.');
  });

  it('carries each choice forward through a second question', async () => {
    const sent: { text: string }[] = [];
    const ask = (question: string, label: string, text: string) => ({
      ...proposal(),
      draft: null,
      labels: null,
      check: null,
      question,
      choices: [{ label, text }],
    });
    const answers = [ask('Which room?', 'Big room', 'the big room'), ask('When?', 'Tomorrow', 'tomorrow'), proposal()];
    renderApp(
      '/o/a/w/w-1',
      api(true, (body) => {
        sent.push(body as { text: string });
        return json(answers[sent.length - 1]);
      }),
    );
    await say('book the room');
    fireEvent.click(await screen.findByRole('button', { name: 'Big room' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tomorrow' }));
    await screen.findByTestId('form');
    expect(sent[2]?.text).toBe('book the room\nthe big room\ntomorrow');
    expect((screen.getByLabelText('Describe a booking') as HTMLInputElement).value).toBe(''); // what was sent goes
  });

  it('drops an answer that comes after the person opened the form themselves', async () => {
    let release: (response: Response) => void = () => {};
    renderApp(
      '/o/a/w/w-1',
      api(true, () => new Promise<Response>((resolve) => (release = resolve)) as never),
    );
    await say('tomorrow');
    fireEvent.click(screen.getByRole('button', { name: 'New booking' }));
    await screen.findByTestId('form');
    release(json(proposal()));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen.props.form?.draft).toBeUndefined();
    expect(screen.queryByText(/^Anna Schmidt: Vacation/)).toBeNull();
  });

  it('says it works while the AI does, in a status line there from the start, and keeps text typed meanwhile', async () => {
    let release: (response: Response) => void = () => {};
    renderApp(
      '/o/a/w/w-1',
      api(true, () => new Promise<Response>((resolve) => (release = resolve)) as never),
    );
    const field = (await screen.findByLabelText('Describe a booking')) as HTMLInputElement;
    const status = document.querySelector('.book-it [role="status"]');
    expect(status).not.toBeNull();
    expect(status?.textContent).toBe('');
    await say('tomorrow');
    await waitFor(() => expect(status?.textContent).toBe('Working…'));
    fireEvent.change(field, { target: { value: 'the day after, actually' } });
    release(json(proposal()));
    await screen.findByTestId('form');
    expect(status?.textContent).toBe('');
    expect(field.value).toBe('the day after, actually');
  });

  it('keys choices apart when two have the same label', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const question = {
      ...proposal(),
      draft: null,
      labels: null,
      check: null,
      question: 'Which Anna?',
      choices: [
        { label: 'Anna', text: 'Anna Schmidt' },
        { label: 'Anna', text: 'Anna Weber' },
      ],
    };
    renderApp(
      '/o/a/w/w-1',
      api(true, () => json(question)),
    );
    await say('Anna is off tomorrow');
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Anna' })).toHaveLength(2));
    expect(document.querySelector('.book-it [role="status"]')?.textContent).toBe('Which Anna?');
    expect(errors.mock.calls.filter((call) => /same key/.test(String(call[0])))).toEqual([]);
    errors.mockRestore();
  });

  it('is in German for a German person', async () => {
    const de = sessionOut({ user: { ...sessionOut().user, locale: 'de-DE' } });
    renderApp(
      '/o/a/w/w-1',
      api(true, () => json(proposal()), de),
    );
    expect(await screen.findByLabelText('Buchung beschreiben')).toBeTruthy();
  });
});

describe('the line', () => {
  const t = (code: string, params?: Record<string, unknown>) =>
    ({
      'app.bookIt.line': `${params?.who}: ${params?.type}, ${params?.when}`,
      'app.bookIt.lineNobody': `${params?.type} for no one yet, ${params?.when}`,
      'app.bookIt.morning': 'morning',
      'app.bookIt.afternoon': 'afternoon',
      'app.bookIt.repeats': 'repeats',
    })[code] ?? code;
  const line = (answer: AiProposeOut, shown = 'Europe/Berlin') => draftLine(answer, t, 'en-GB', 'Europe/Berlin', shown);

  it('names whole days, the end as the last one', () => {
    expect(line(proposal({}, 'day'))).toBe('Anna Schmidt: Vacation, 23 December – 2 January');
  });

  it('says that nobody and nothing is chosen yet', () => {
    const answer = proposal({}, 'day');
    const nobody = { ...answer, labels: { ...answer.labels, resources: {} } } as AiProposeOut;
    expect(line(nobody)).toBe('Vacation for no one yet, 23 December – 2 January');
  });

  it('names a half day', () => {
    const afternoon = proposal({ start: '2026-12-18T12:00:00+01:00', end: '2026-12-19T00:00:00+01:00' });
    expect(line(afternoon)).toBe('Anna Schmidt: Vacation, 18 December, afternoon');
    const mornings = proposal({ start: '2026-12-17T00:00:00+01:00', end: '2026-12-18T12:00:00+01:00' });
    expect(line(mornings)).toBe('Anna Schmidt: Vacation, 17 December – 18 December, morning');
  });

  it('shows a timed booking’s times in the person’s zone, and a repeat', () => {
    const timed = proposal({ start: '2027-01-15T10:00:00+01:00', end: '2027-01-15T12:00:00+01:00' }, 'minute');
    expect(line(timed, 'Europe/London')).toBe('Anna Schmidt: Vacation, 15 January, 09:00–11:00');
    const weekly = proposal({ ...timed.draft, rule: 'FREQ=WEEKLY;COUNT=4;BYDAY=FR' } as never, 'minute');
    expect(line(weekly)).toBe('Anna Schmidt: Vacation, 15 January, 10:00–12:00, repeats');
  });

  it('keeps a choice within 2,000 characters, trimming the original', () => {
    const sent = withChoice('x'.repeat(2000), 'the big room');
    expect(sent.length).toBe(2000);
    expect(sent.endsWith('\nthe big room')).toBe(true);
  });
});
