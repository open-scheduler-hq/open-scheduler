/**
 * A clipboard for the page's own `copy` and `paste` events: happy-dom has none. What was copied is read from what the
 * event took, as a browser puts it into the system's.
 */
import { fireEvent } from '@testing-library/react';

/** What a copy or a paste carries, by type. */
export type Carried = Record<string, string>;

function dataOf(carried: Carried): DataTransfer {
  return {
    getData: (type: string) => carried[type] ?? '',
    setData: (type: string, value: string) => {
      carried[type] = value;
    },
    get types() {
      return Object.keys(carried);
    },
  } as unknown as DataTransfer;
}

const focused = () => document.activeElement ?? document.body;

/** Ctrl+C where the focus is; null: the page left it to the browser. */
export function copy(): Carried | null {
  const carried: Carried = {};
  return fireEvent.copy(focused(), { clipboardData: dataOf(carried) }) ? null : carried;
}

/** Ctrl+V where the focus is; whether the page took it. */
export const paste = (carried: Carried | string): boolean =>
  !fireEvent.paste(focused(), {
    clipboardData: dataOf(typeof carried === 'string' ? { 'text/plain': carried } : carried),
  });
