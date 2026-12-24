/**
 * Light, dark or the system's (M11 spec §3): `public/scheme.js` sets it before the page is drawn, `useMode` reads and
 * changes it, and both read the same place in the browser's storage.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MODE_KEY, useMode } from '../src/theme/mode';
import { pointerIs } from './pointer';
import { apiFor, renderTree, sessionOut } from './render';

const root = document.documentElement;
let dark = false;
let listeners: ((event: { matches: boolean }) => void)[] = [];

/** The system's own choice, changed while the app runs. */
function systemTurns(to: boolean): void {
  dark = to;
  act(() => {
    for (const listener of [...listeners]) listener({ matches: to });
  });
}

beforeEach(() => {
  dark = false;
  listeners = [];
  window.localStorage.clear();
  delete root.dataset.scheme;
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
    const add = (listener: (event: { matches: boolean }) => void) => {
      if (query.includes('prefers-color-scheme')) listeners.push(listener);
    };
    const remove = (listener: unknown) => {
      listeners = listeners.filter((each) => each !== listener);
    };
    return {
      get matches() {
        return pointerIs(query) ?? (query === '(prefers-color-scheme: dark)' && dark);
      },
      media: query,
      addListener: add,
      removeListener: remove,
      addEventListener: (_: string, listener: (event: { matches: boolean }) => void) => add(listener),
      removeEventListener: (_: string, listener: unknown) => remove(listener),
    } as unknown as MediaQueryList;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  delete root.dataset.scheme;
});

describe('scheme.js', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'public', 'scheme.js'), 'utf8');
  // As the browser runs a classic script: in the page's own scope.
  const run = () => new Function(source)();

  it.each([
    ['light', false, 'light'],
    ['light', true, 'light'],
    ['dark', false, 'dark'],
    ['dark', true, 'dark'],
    ['system', false, 'light'],
    ['system', true, 'dark'],
    [null, false, 'light'],
    [null, true, 'dark'],
    ['purple', false, 'light'],
    ['purple', true, 'dark'],
  ])('with %s chosen and the system dark: %s, shows %s', (chosen, system, shown) => {
    dark = system;
    if (chosen) window.localStorage.setItem(MODE_KEY, chosen);
    run();
    expect(root.dataset.scheme).toBe(shown);
  });

  it('shows the system’s where the browser refuses its storage', () => {
    dark = true;
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    run();
    expect(root.dataset.scheme).toBe('dark');
  });

  it('is small, and names nothing of a version: the browser keeps it for an hour, after an upgrade too', () => {
    expect(source.length).toBeLessThan(1000);
    expect(source).not.toMatch(/import|assets|\/api\//);
  });
});

function Choices() {
  const { mode, setMode } = useMode();
  return (
    <>
      <output>{mode}</output>
      {(['light', 'dark', 'system'] as const).map((each) => (
        <button key={each} type="button" onClick={() => setMode(each)}>
          {each}
        </button>
      ))}
    </>
  );
}

describe('useMode', () => {
  const open = async () => {
    renderTree('/', apiFor(sessionOut()), <Choices />);
    return screen.findByRole('status');
  };
  const choose = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

  it('starts with the system’s, and follows it', async () => {
    const mode = await open();
    expect([mode.textContent, root.dataset.scheme]).toEqual(['system', 'light']);
    systemTurns(true);
    expect([mode.textContent, root.dataset.scheme]).toEqual(['system', 'dark']);
  });

  it('keeps what is chosen, whatever the system does', async () => {
    const mode = await open();
    choose('dark');
    expect([mode.textContent, root.dataset.scheme]).toEqual(['dark', 'dark']);
    expect(window.localStorage.getItem(MODE_KEY)).toBe('dark');
    systemTurns(true);
    systemTurns(false);
    expect(root.dataset.scheme).toBe('dark');
    choose('system');
    expect([mode.textContent, root.dataset.scheme]).toEqual(['system', 'light']);
  });

  it('starts with what was chosen before, from its first render', async () => {
    window.localStorage.setItem(MODE_KEY, 'dark');
    const mode = await open();
    expect([mode.textContent, root.dataset.scheme]).toEqual(['dark', 'dark']);
  });

  it('reads anything it doesn’t know as the system’s', async () => {
    window.localStorage.setItem(MODE_KEY, 'purple');
    const mode = await open();
    expect(mode.textContent).toBe('system');
    choose('dark');
    expect(root.dataset.scheme).toBe('dark');
  });

  it('follows a choice made in another tab', async () => {
    const mode = await open();
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: MODE_KEY, newValue: 'dark' }));
    });
    expect([mode.textContent, root.dataset.scheme]).toEqual(['dark', 'dark']);
  });

  it('changes for this visit where the browser refuses its storage', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    const mode = await open();
    choose('dark');
    expect([mode.textContent, root.dataset.scheme]).toEqual(['dark', 'dark']);
  });
});
