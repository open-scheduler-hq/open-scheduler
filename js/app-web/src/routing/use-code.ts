import { useState } from 'react';
import { takeCapturedCode } from './fragment';

/**
 * The emailed code `main.tsx` took from the fragment, for this page: taken once, when it mounts (React keeps the
 * first result of a state's initializer, StrictMode's second call included), and null after a reload.
 */
export function useCapturedCode(): string | null {
  const [code] = useState(takeCapturedCode);
  return code;
}
