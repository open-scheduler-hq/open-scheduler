/** What runs after each navigation: a menu that closes when one of its links goes elsewhere. */
import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router';

/**
 * Runs `handler` after each navigation (a new location), never when first drawn: a menu opened before the page's
 * effects ran would close again.
 */
export function useOnNavigation(handler: () => void): void {
  const location = useLocation();
  const seen = useRef(location.key);
  const run = useRef(handler);
  run.current = handler;
  useEffect(() => {
    if (seen.current === location.key) return;
    seen.current = location.key;
    run.current();
  }, [location.key]);
}
