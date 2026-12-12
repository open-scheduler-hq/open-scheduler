import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
});

// `findBy…` and `waitFor` give up after a second by default: too soon on a busy machine.
configure({ asyncUtilTimeout: 4000 });
