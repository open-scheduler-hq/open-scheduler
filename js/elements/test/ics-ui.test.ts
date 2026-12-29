// @vitest-environment happy-dom
import { type ActionContribution, createRegistry, type ViewContext, type Workspace } from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { icsUi } from '../src/builtin/ics-ui';
import {
  API_BASE,
  button,
  type FakeView,
  type FakeViewOptions,
  fakeView,
  from,
  json,
  openedDialog,
} from './view-context';

const PATH = `/v1/plugins/ics/f/${'A'.repeat(43)}.ics`;
const FEEDS = `${API_BASE}/v1/plugins/ics/feeds`;
const LAB = { id: 'w1', name: 'Lab' } as Workspace;

/** The server's answer to making a feed, from the API as the browser reached it. */
function created(url = `${API_BASE}${PATH}`, at = FEEDS): Response {
  return from(at, json({ id: 'f1', name: 'Lab', url, path: PATH }, 201));
}

function subscribeAction(): ActionContribution<ViewContext> {
  const registry = createRegistry();
  registry.use(icsUi);
  const [action] = registry.list('toolbarActions', new Set(['ics']));
  if (!action) throw new Error('no ics.subscribe');
  return action;
}

/** Starts "Subscribe" in a view of the Lab whose server answers `serve`; resolves once the first dialog is open. */
async function subscribing(options: Partial<FakeViewOptions> = {}): Promise<FakeView & { done: Promise<void> }> {
  const view = fakeView({ serve: () => created(), workspace: LAB, ...options });
  const done = Promise.resolve(subscribeAction().run(view.ctx));
  await vi.waitFor(() => openedDialog(view.root));
  return { ...view, done };
}

function field(root: ShadowRoot, label: string): HTMLInputElement {
  const found = [...openedDialog(root).querySelectorAll('label')].find((l) => l.textContent?.includes(label));
  const input = found?.querySelector('input');
  if (!input) throw new Error(`no field "${label}"`);
  return input;
}

/** The open dialog's checkboxes by their labels, in order. */
function checkboxes(root: ShadowRoot): (string | undefined)[] {
  const labels = [...openedDialog(root).querySelectorAll('label')];
  return labels.filter((label) => label.querySelector('[type="checkbox"]')).map((label) => label.textContent?.trim());
}

/** Presses Create, and gives which bookings the feed was asked for. */
async function chosen(view: FakeView): Promise<{ mine: unknown; for_me: unknown }> {
  await create(view);
  const sent = await view.requests[0]?.json();
  return { mine: sent?.mine, for_me: sent?.for_me };
}

function title(root: ShadowRoot): string | null | undefined {
  return root.querySelector('dialog[open] h2')?.textContent;
}

/** Fills nothing in, presses Create, and waits for the dialog with the address. */
async function create(view: FakeView): Promise<HTMLDialogElement> {
  button(view.root, 'Create').click();
  await vi.waitFor(() => expect(title(view.root)).toBe('Your calendar address'));
  return openedDialog(view.root);
}

let copied: string[];

beforeEach(() => {
  copied = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  });
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('icsUi', () => {
  it('adds "Subscribe" to the toolbar when the server has the ics plugin', () => {
    const registry = createRegistry();
    registry.use(icsUi);
    expect(registry.list('toolbarActions', new Set())).toEqual([]);
    expect(registry.list('toolbarActions', new Set(['ics']))).toMatchObject([
      { id: 'ics.subscribe', plugin: 'ics-ui', requires: 'ics', label: 'ui.ics.subscribe' },
    ]);
  });

  it('asks for a name, "Only my bookings" and "Show details": the workspace’s name, mine, busy only', async () => {
    const view = await subscribing();
    expect(title(view.root)).toBe('Subscribe in a calendar app');
    expect(field(view.root, 'Name').value).toBe('Lab');
    expect(field(view.root, 'Only my bookings').checked).toBe(true);
    expect(field(view.root, 'Show details').checked).toBe(false);
    button(view.root, 'Cancel').click();
    await view.done;
  });

  it('makes a feed of the workspace from what the dialog says, in the language of the view', async () => {
    const view = await subscribing({ locale: 'de' });
    field(view.root, 'Name').value = '  Mein Labor ';
    field(view.root, 'Nur meine Buchungen').checked = false;
    field(view.root, 'Details zeigen').checked = true;
    button(view.root, 'Anlegen').click();
    await vi.waitFor(() => expect(view.requests).toHaveLength(1));
    const [request] = view.requests;
    expect([request?.method, request?.url]).toEqual(['POST', FEEDS]);
    expect(await request?.json()).toEqual({
      name: 'Mein Labor',
      workspace_ids: ['w1'],
      mine: false,
      for_me: false,
      details: true,
      locale: 'de',
    });
    await vi.waitFor(() => expect(title(view.root)).toBe('Ihre Kalender-Adresse'));
  });

  it('has the person’s own bookings only while “Only my bookings” is on, not what they made for others', async () => {
    const view = await subscribing({ actions: ['book'] });
    expect(checkboxes(view.root)).toEqual(['Only my bookings', 'Show details']); // no question they can't have
    expect(await chosen(view)).toEqual({ mine: true, for_me: true });
  });

  it('starts with everyone’s bookings where the page that runs it says so', async () => {
    const view = fakeView({ serve: () => created(), workspace: LAB, actions: ['book', 'book_others'] });
    const done = Promise.resolve(subscribeAction().run({ ...view.ctx, feed: { mine: false } }));
    await vi.waitFor(() => openedDialog(view.root));
    expect(field(view.root, 'Only my bookings').checked).toBe(false);
    const entered = field(view.root, 'Also bookings I entered for others');
    expect(entered.disabled).toBe(true); // everyone's has them
    field(view.root, 'Only my bookings').click();
    expect(entered.disabled).toBe(false);
    field(view.root, 'Only my bookings').click();
    expect(await chosen(view)).toEqual({ mine: false, for_me: false });
    button(view.root, 'Close').click();
    await done;
  });

  describe('for whoever may book for others', () => {
    const DESK = ['book', 'book_others'] as const;
    const ENTERED = 'Also bookings I entered for others';

    it('offers those they entered for others too, off at first', async () => {
      const view = await subscribing({ actions: DESK });
      expect(checkboxes(view.root)).toEqual(['Only my bookings', ENTERED, 'Show details']);
      expect(field(view.root, ENTERED)).toMatchObject({ checked: false, disabled: false });
      expect(await chosen(view)).toEqual({ mine: true, for_me: true });
    });

    it('has them with the person’s own when it is on', async () => {
      const view = await subscribing({ actions: DESK });
      field(view.root, ENTERED).click();
      expect(await chosen(view)).toEqual({ mine: true, for_me: false });
    });

    it('can’t be changed while everyone’s bookings are asked for, and doesn’t count then', async () => {
      const view = await subscribing({ actions: DESK });
      const [mine, entered] = [field(view.root, 'Only my bookings'), field(view.root, ENTERED)];
      mine.click();
      expect([mine.checked, entered.disabled]).toEqual([false, true]);
      mine.click();
      expect([mine.checked, entered.disabled]).toEqual([true, false]);
      mine.click();
      expect(await chosen(view)).toEqual({ mine: false, for_me: false });
    });

    it('asks in German', async () => {
      const view = await subscribing({ actions: DESK, locale: 'de' });
      expect(checkboxes(view.root)).toEqual([
        'Nur meine Buchungen',
        'Auch Buchungen, die ich für andere eingetragen habe',
        'Details zeigen',
      ]);
      button(view.root, 'Abbrechen').click();
      await view.done;
    });
  });

  it('shows the address once, with a copy button that leaves the dialog open, and a link for calendar apps', async () => {
    const view = await subscribing();
    const shown = await create(view);
    const address = `${API_BASE}${PATH}`;
    expect(shown.textContent).toContain('it’s shown only once');
    expect(field(view.root, 'Calendar address')).toMatchObject({ value: address, readOnly: true });
    const link = shown.querySelector('a');
    expect([link?.textContent, link?.getAttribute('href')]).toEqual([
      'Open in a calendar app',
      `webcals://scheduler.example/api${PATH}`,
    ]);
    button(view.root, 'Copy').click();
    await vi.waitFor(() => expect(shown.querySelector('[role="status"]')?.textContent).toBe('Copied.'));
    expect(copied).toEqual([address]);
    expect(shown.open).toBe(true);
    button(view.root, 'Close').click();
    await view.done;
    expect(view.root.querySelector('dialog')).toBeNull();
    expect(view.toasts).toEqual([]);
  });

  it('links calendar apps with webcal:// to an http address', async () => {
    const at = 'http://localhost:8000/v1/plugins/ics/feeds';
    const view = await subscribing({ serve: () => created(`http://localhost:8000${PATH}`, at) });
    const shown = await create(view);
    expect(shown.querySelector('a')?.getAttribute('href')).toBe(`webcal://localhost:8000${PATH}`);
  });

  it('gives the address where this browser reaches the API, not where the server thinks it is', async () => {
    const view = await subscribing({ serve: () => created(`http://10.0.0.5:8000${PATH}`) }); // behind a proxy
    await create(view);
    expect(field(view.root, 'Calendar address').value).toBe(`${API_BASE}${PATH}`);
  });

  it('gives the server’s address when the answer doesn’t say where it came from', async () => {
    const view = await subscribing({ serve: () => created(`https://cal.example${PATH}`, '') });
    await create(view);
    expect(field(view.root, 'Calendar address').value).toBe(`https://cal.example${PATH}`);
  });

  it('makes nothing on Cancel', async () => {
    const view = await subscribing();
    button(view.root, 'Cancel').click();
    await view.done;
    expect(view.requests).toEqual([]);
    expect(view.root.querySelector('dialog')).toBeNull();
  });

  it('names the feed after the workspace when the name is left empty, and "Calendar" before the first load', async () => {
    for (const workspace of [LAB, undefined]) {
      const view = await subscribing({ workspace });
      field(view.root, 'Name').value = ' ';
      await create(view);
      const body = await view.requests[0]?.json();
      expect(body?.name).toBe(workspace ? 'Lab' : 'Calendar');
      button(view.root, 'Close').click();
      await view.done;
    }
  });

  it('says why when the server refuses, and shows no address', async () => {
    const problem = {
      status: 422,
      title: 'Unprocessable Content',
      code: 'ics.too_many_feeds',
      detail: 'You have 50 calendar feeds, the most there may be.',
      params: { max: 50 },
    };
    const view = await subscribing({ serve: () => json(problem, 422) });
    button(view.root, 'Create').click();
    await view.done;
    expect(view.toasts).toEqual([['You have 50 calendar feeds, the most there may be.', 'error']]);
    expect(view.root.querySelector('dialog')).toBeNull();
  });

  it('says the server can’t be reached when the request fails', async () => {
    const view = await subscribing({
      serve: () => {
        throw new TypeError('Failed to fetch');
      },
    });
    button(view.root, 'Create').click();
    await view.done;
    expect(view.toasts).toEqual([['The server can’t be reached. Check your connection and try again.', 'error']]);
  });

  it('selects the address for copying by hand when the clipboard can’t be used (a page on plain http)', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    const view = await subscribing();
    const shown = await create(view);
    button(view.root, 'Copy').click();
    await vi.waitFor(() =>
      expect(shown.querySelector('[role="status"]')?.textContent).toBe(
        'Couldn’t copy. The address is selected: copy it with your keyboard.',
      ),
    );
    const address = field(view.root, 'Calendar address');
    expect([address.selectionStart, address.selectionEnd]).toEqual([0, address.value.length]);
    expect(shown.open).toBe(true);
  });
});
