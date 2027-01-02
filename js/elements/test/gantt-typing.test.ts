// @vitest-environment happy-dom
/** Rows change one change after the other, and only while nobody types (M12 spec §5.3). In a browser: gantt.spec.ts. */
import type { Gantt } from '@bryntum/gantt-community';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Typing } from '../src/gantt/typing';

/** A chart without an open editor, as far as `Typing` knows one. */
function chart(edit: object = {}): Gantt {
  const nothing = () => undefined;
  const cellEdit = {
    ...Object.fromEntries(
      [
        'startEditing',
        'finishEditing',
        'finishAndEditNextCell',
        'finishAndEditPrevCell',
        'finishAndEditNextRow',
        'finishAndEditPrevRow',
        'cancelEditing',
        'onGridRefreshed',
      ].map((name) => [name, nothing]),
    ),
    ...edit,
  };
  const element = document.body.appendChild(document.createElement('div'));
  return { element, features: { cellEdit }, taskStore: { getById: nothing } } as unknown as Gantt;
}

/** An open editor of Bryntum's with `value` in it, where nothing was. */
const editor = (value: unknown, isValid = true) => ({ isValid, inputField: { value }, oldValue: undefined });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it('lets a change of rows end before the next one begins', async () => {
  const typing = new Typing(chart());
  const log: string[] = [];
  const change = (name: string, ms: number) => async () => {
    log.push(`${name} begins`);
    await new Promise((resolve) => setTimeout(resolve, ms));
    log.push(`${name} ends`);
  };
  const all = [typing.around(change('one', 50)), typing.around(change('two', 10)), typing.around(change('three', 0))];
  await vi.advanceTimersByTimeAsync(100);
  await Promise.all(all);
  expect(log).toEqual(['one begins', 'one ends', 'two begins', 'two ends', 'three begins', 'three ends']);
});

it('goes on after a change that failed, and after one that never ends', async () => {
  const typing = new Typing(chart());
  const done = vi.fn(async () => undefined);
  const failed = typing.around(() => Promise.reject(new Error('broken')));
  const next = typing.around(done);
  await expect(failed).rejects.toThrow('broken');
  await next;
  expect(done).toHaveBeenCalledTimes(1);
  void typing.around(() => new Promise(() => undefined));
  void typing.around(done);
  await vi.advanceTimersByTimeAsync(4900); // sooner than the queue gives up on it, which then repairs the rows
  expect(done).toHaveBeenCalledTimes(2);
});

it('ends an editor as a blur does before its row goes, and says what can’t be taken', async () => {
  const log: string[] = [];
  const open = (valid: boolean) => {
    const made = chart({
      editorContext: { record: { id: 'walls' }, columnId: 'osg-duration', editor: editor('half a day', valid) },
      finishEditing: () => {
        log.push('finished');
        if (valid) features.cellEdit.editorContext = null;
        return Promise.resolve(valid);
      },
      cancelEditing: () => {
        log.push('cancelled');
        features.cellEdit.editorContext = null;
      },
    });
    const { features } = made as unknown as { features: { cellEdit: { editorContext: unknown } } };
    made.element.innerHTML = '<div class="b-editor"><input value="half a day"></div>';
    made.element.querySelector('input')?.focus();
    return new Typing(made, (...lost) => log.push(`lost ${lost.join(', ')}`));
  };
  const rows = async () => void log.push('rows');
  const end = async (typing: Promise<boolean>) => {
    await vi.advanceTimersByTimeAsync(10);
    await typing;
    return log.splice(0);
  };
  expect(await end(open(true).around(rows, (id) => id === 'walls'))).toEqual(['finished', 'rows']);
  expect(await end(open(false).around(rows, (id) => id === 'walls'))).toEqual([
    'finished',
    'lost walls, osg-duration, half a day',
    'cancelled',
    'rows',
  ]);
  // Another row goes: nothing is asked for, and only this chart without rows can't open the editor again.
  expect(await end(open(true).around(rows, (id) => id === 'roof'))).toEqual([
    'cancelled',
    'rows',
    'lost walls, osg-duration, half a day',
  ]);
});

it('lets what is typed on after its row went go nowhere, until the reader does something else', async () => {
  const made = chart({ editorContext: { record: { id: 'walls' }, columnId: 'osg-name', editor: editor('New') } });
  made.element.innerHTML = '<div class="b-editor"><input></div><button></button>';
  const button = made.element.querySelector('button') as HTMLButtonElement;
  const typing = new Typing(made);
  const goes = async () => {
    made.element.querySelector('input')?.focus();
    const gone = typing.around(
      async () => button.focus(),
      () => true,
    );
    await vi.advanceTimersByTimeAsync(10);
    await gone;
  };
  await goes();
  const heard: string[] = [];
  button.addEventListener('keydown', ({ key }) => heard.push(key));
  const press = (key: string) =>
    button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  for (const key of ['a', ' ', 'Shift', 'B', 'Backspace', 'Enter', 'Delete']) {
    press(key);
    await vi.advanceTimersByTimeAsync(600);
  }
  expect(heard).toEqual(['Shift']);
  press('ArrowDown');
  press('x');
  expect(heard).toEqual(['Shift', 'ArrowDown', 'x']);
  await goes();
  press('y');
  await vi.advanceTimersByTimeAsync(1100); // they paused
  press('z');
  await goes();
  made.element.dispatchEvent(new Event('pointerdown')); // or pressed somewhere
  press('!');
  expect(heard.slice(3)).toEqual(['z', '!']);
});

it('ends an editor before the chart is made anew, and says what its column doesn’t take', async () => {
  const log: string[] = [];
  const finish = async (value: string, valid: boolean) => {
    const made = chart({
      editorContext: { record: { id: 'walls' }, columnId: 'osg-duration', editor: editor(value, valid) },
      finishEditing: () => {
        log.push('finished');
        return Promise.resolve(valid);
      },
    });
    made.element.innerHTML = `<div class="b-editor"><input value="${value}"></div>`;
    const typing = new Typing(made, (...lost) => log.push(`lost ${lost.join(', ')}`));
    const left = await typing.finish();
    const key = new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true });
    made.element.dispatchEvent(key);
    return [left, key.defaultPrevented];
  };
  expect(await finish('2 weeks', true)).toEqual([{ columnId: 'osg-duration', typed: true }, true]);
  expect(log.splice(0)).toEqual(['finished']);
  expect(await finish('half a day', false)).toEqual([{ columnId: 'osg-duration', typed: true }, true]);
  expect(log.splice(0)).toEqual(['finished', 'lost walls, osg-duration, half a day']);
  // Nothing was typed yet: what comes now is for the same cell in the new chart.
  expect(await finish('', true)).toEqual([{ columnId: 'osg-duration', typed: false }, false]);
  expect(await new Typing(chart()).finish()).toBeUndefined();
});

it('gives what was typed at once where the chart goes with its page', () => {
  const take = (value: unknown, text: string, valid = true, old?: unknown) => {
    const cancelEditing = vi.fn();
    const made = chart({
      editorContext: {
        record: { id: 'walls' },
        column: { id: 'osg-start' },
        editor: { ...editor(value, valid), oldValue: old },
      },
      cancelEditing,
    });
    made.element.innerHTML = '<div class="b-editor"><input><input></div>';
    for (const [at, input] of made.element.querySelectorAll('input').entries()) input.value = text.split('|')[at] ?? '';
    const left = new Typing(made).take();
    expect(cancelEditing).toHaveBeenCalledTimes(1);
    return left;
  };
  const day = new Date(2027, 2, 1, 8, 30);
  const walls = { id: 'walls', columnId: 'osg-start' };
  expect(take(day, '01/03/2027|08:30')).toEqual({ ...walls, value: day, text: '01/03/2027 08:30', valid: true });
  expect(take(null, 'soon|', false)).toEqual({ ...walls, value: null, text: 'soon', valid: false });
  expect(take(new Date(+day), '01/03/2027|08:30', true, day)).toBeUndefined(); // as it was
  expect(take('', '', true, null)).toBeUndefined();
  expect(new Typing(chart()).take()).toBeUndefined();
});

it('asks for what is in an editor once, whoever ends it first', () => {
  const open = () => {
    const context = { record: { id: 'walls' }, columnId: 'osg-name', editor: editor('New') };
    const made = chart({ editorContext: context, cancelEditing: vi.fn() });
    made.element.innerHTML = '<div class="b-editor"><input value="New"></div>';
    return { context, typing: new Typing(made), edit: made.features.cellEdit as unknown as Record<string, unknown> };
  };
  // Bryntum is on its way out of it, after Enter, when the host ends it: its own question comes later.
  const late = open();
  expect(late.typing.take()).toMatchObject({ id: 'walls', value: 'New' });
  expect(late.edit.cancelEditing).toHaveBeenCalledTimes(1);
  expect(late.typing.asks(late.context)).toBe(false);
  // The other way round: the host ends it while it hears the question.
  const early = open();
  expect(early.typing.asks(early.context)).toBe(true);
  expect(early.typing.take()).toBeUndefined();
  expect(early.edit.cancelEditing).toHaveBeenCalledTimes(1);
});

it('says what was typed if its cell can’t be opened again after a change of rows', async () => {
  const lost = vi.fn();
  for (const [value, there] of [
    ['12', true],
    ['', true],
    ['12', false],
  ] as const) {
    const made = chart({
      editorContext: { record: { id: 'walls' }, columnId: 'osg-cost', editor: editor(value) },
      cancelEditing: () => {
        made.element.innerHTML = '';
      },
    });
    Object.assign(made, { getCell: () => ({}), isDestroyed: false });
    Object.assign(made.taskStore, { getById: () => (there ? { id: 'walls' } : null) });
    made.element.innerHTML = `<div class="b-editor"><input value="${value}"></div>`;
    made.element.querySelector('input')?.focus();
    const change = new Typing(made, lost).around(async () => undefined);
    await vi.advanceTimersByTimeAsync(10);
    expect(await change).toBe(false);
  }
  expect(lost.mock.calls).toEqual([
    ['walls', 'osg-cost', '12'],
    ['walls', 'osg-cost', '12'],
  ]);
});
