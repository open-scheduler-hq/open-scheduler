/**
 * What another menu of the plan's page can call (M12 spec §5.1): `copyRows` and `pasteAt`, for a task's own menu.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppTranslator } from '../src/i18n';
import { I18nProvider } from '../src/i18n/provider';
import { type CopyPaste, useCopyPaste } from '../src/products/gantt/copy-paste';
import { readOwn } from '../src/products/gantt/copy-write';
import type { OpenPlan, Task } from '../src/products/gantt/data';
import type { PlanState, PlanStore } from '../src/products/gantt/plan-store';
import { withWords } from '../src/products/gantt/words';
import { type Carried, copy } from './clipboard';
import { chosen, mouse } from './controls';
import { planOut, taskId, taskOut } from './gantt';

const tasks: Task[] = [
  taskOut(1, { name: 'House', group: true }),
  taskOut(2, { name: 'Roof', parent_id: taskId(1) }),
  taskOut(3, { name: 'Paint' }),
];
const words = {
  t: withWords(createAppTranslator('en').t, 'en', {}),
  tag: 'en',
  unit: 'day' as const,
  zone: 'UTC',
  today: '2027-03-10',
};

/** What a page has of it, and what it was told. */
interface Seen {
  state: PlanState;
  said: (string | null)[];
  clipboard?: CopyPaste;
}

function Page({ seen, history }: { seen: Seen; history: boolean }) {
  const { state, said } = seen;
  seen.clipboard = useCopyPaste({
    store: { state, subscribe: () => () => undefined } as unknown as PlanStore,
    state,
    words,
    shown: { rows: null, found: 3, filtered: false, grouped: false, has: () => true },
    columns: ['number', 'name', 'start'],
    tasks: !history,
    onSaid: (sentence) => said.push(sentence),
    onPasted: () => undefined,
    onRefused: () => undefined,
  });
  return (
    <main>
      <div data-row={taskId(3)} tabIndex={-1}>
        Paint
      </div>
      {seen.clipboard.dialog}
    </main>
  );
}

function setUp(history = false) {
  mouse();
  const state = {
    phase: 'ready',
    plan: planOut() as unknown as OpenPlan,
    tasks,
    links: [],
    byId: new Map(tasks.map((task) => [task.id, task])),
  } as unknown as PlanState;
  const seen: Seen = { state, said: [] };
  render(
    <I18nProvider tag="en">
      <Page seen={seen} history={history} />
    </I18nProvider>,
  );
  return { said: seen.said, clipboard: () => seen.clipboard as CopyPaste };
}

afterEach(() => vi.restoreAllMocks());

describe('a task’s own menu', () => {
  it('copies tasks by their ids, whatever has the focus', () => {
    const { said, clipboard } = setUp();
    let carried: Carried | null = null;
    document.execCommand = vi.fn(() => {
      carried = copy();
      return true;
    });
    act(() => clipboard().copyRows([taskId(1)]));
    expect(document.execCommand).toHaveBeenCalledWith('copy');
    const own = readOwn((carried as Carried | null)?.['application/vnd.open-scheduler.gantt+json'] ?? '');
    expect(own?.tasks.map(({ name }) => name)).toEqual(['House', 'Roof']);
    expect(said).toEqual(['Copied 2 tasks.']);
    // Asked once: the next key copies what has the focus, here nothing.
    expect(copy()).toBeNull();
  });

  it('says so where the browser doesn’t let it', () => {
    const { said, clipboard } = setUp();
    document.execCommand = vi.fn(() => false);
    act(() => clipboard().copyRows([taskId(1)]));
    expect(said).toEqual(['The browser didn’t let the page copy. Select the row and press Ctrl+C, or Cmd+C on a Mac.']);
  });

  it('pastes after a task, through the field', async () => {
    const { clipboard } = setUp();
    act(() => clipboard().pasteAt(taskId(1)));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Copied rows' }), { target: { value: 'Cellar' } });
    expect(chosen(screen.getByRole('combobox', { name: 'Where' }))).toBe('After “House”');
    expect(screen.getByRole('button', { name: 'Add 1 task' })).toBeTruthy();
  });

  it('has nothing to do with the rows of a history', () => {
    const focus = () => act(() => screen.getByText('Paint').focus());
    setUp();
    focus();
    expect(copy()).not.toBeNull();
    cleanup();
    setUp(true);
    focus();
    expect(copy()).toBeNull();
  });
});
