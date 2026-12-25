/** The system's light or dark for a test, changed while the app runs, and the window's width. */
import { act } from '@testing-library/react';
import { vi } from 'vitest';
import { NARROW_PX } from '../src/shell/narrow';
import { pointerIs } from './pointer';

type Listener = (event: { matches: boolean }) => void;

let dark = false;
let listeners: Listener[] = [];

/** Starts with a light system, nothing chosen and a wide window (`narrow`: a phone's). In `beforeEach`. */
export function lightSystem(options: { narrow?: boolean } = {}): void {
  dark = false;
  listeners = [];
  window.localStorage.clear();
  delete document.documentElement.dataset.scheme;
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
    const add = (listener: Listener) => {
      if (query.includes('prefers-color-scheme')) listeners.push(listener);
    };
    const remove = (listener: unknown) => {
      listeners = listeners.filter((each) => each !== listener);
    };
    return {
      get matches() {
        if (query === '(prefers-color-scheme: dark)') return dark;
        return pointerIs(query) ?? (options.narrow === true && query.includes(`max-width: ${NARROW_PX - 0.02}px`));
      },
      media: query,
      addListener: add,
      removeListener: remove,
      addEventListener: (_: string, listener: Listener) => add(listener),
      removeEventListener: (_: string, listener: unknown) => remove(listener),
    } as unknown as MediaQueryList;
  });
}

/** Ends what `lightSystem` began. In `afterEach`. */
export function endSystem(): void {
  vi.restoreAllMocks();
  window.localStorage.clear();
  delete document.documentElement.dataset.scheme;
}

/** The system's own choice, changed while the app runs. */
export function systemTurns(to: 'light' | 'dark'): void {
  dark = to === 'dark';
  act(() => {
    for (const listener of [...listeners]) listener({ matches: dark });
  });
}

/** The browser refuses its storage, as it may in a private window. */
export function refuseStorage(): void {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError');
  });
}

/** What the page shows: `light` or `dark`. */
export const shown = () => document.documentElement.dataset.scheme;
