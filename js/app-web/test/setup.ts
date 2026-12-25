import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';
import { answer, pointer, systemIs } from './pointer';

// The tests' steps are a finger's: the system's own lists, days and times (`mouse()` in controls.ts switches a test).
// And nothing fades (pointer.ts).
if (typeof window !== 'undefined') {
  const asked = window.matchMedia.bind(window);
  window.matchMedia = (query) => {
    const is = systemIs(query);
    return is === null ? asked(query) : answer(query, is);
  };
}

afterEach(() => {
  cleanup();
  pointer.coarse = true;
});

// `findBy…` and `waitFor` give up after a second by default: too soon on a busy machine.
configure({ asyncUtilTimeout: 4000 });
