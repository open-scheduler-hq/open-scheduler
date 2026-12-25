/**
 * Light, dark, or as the system has it (M11 spec §3). The browser remembers the choice, and other tabs follow it.
 * `public/scheme.js` reads the same place before the page is drawn.
 */
import { type StorageManager, useColorScheme } from '@mui/material/styles';

export type Mode = 'light' | 'dark' | 'system';

/** Where the browser's storage keeps the choice. */
export const MODE_KEY = 'os-mode';

/** What the storage holds as a mode: anything but light and dark reads as the system's, as in `scheme.js`. */
function modeOf(kept: string | null | undefined): Mode {
  return kept === 'light' || kept === 'dark' ? kept : 'system';
}

/**
 * MUI's way to the storage, for the mode alone: it asks for the names of its colour schemes the same way, and the app
 * has one light and one dark. MUI's own hands on whatever the storage holds: with a mode nobody knows, the page would
 * stop following the system. A browser may refuse its storage: then a choice holds for this visit.
 */
export const modeStorage: StorageManager = ({ key }) => {
  if (key !== MODE_KEY) return { get: (first) => first, set: () => undefined, subscribe: () => () => undefined };
  const read = () => {
    try {
      return modeOf(window.localStorage.getItem(MODE_KEY));
    } catch {
      return 'system';
    }
  };
  return {
    get: read,
    set: (mode) => {
      // Not when it says so already: a choice another tab made comes back here, and one that only the other tab's
      // version of the app knows stays that tab's.
      if (read() === mode) return;
      try {
        window.localStorage.setItem(MODE_KEY, mode);
      } catch {
        // For this visit only.
      }
    },
    subscribe: (changed) => {
      const listener = (event: StorageEvent) => {
        // `key` is null when the whole storage was emptied.
        if (event.key === MODE_KEY || event.key === null) changed(modeOf(event.newValue));
      };
      window.addEventListener('storage', listener);
      return () => window.removeEventListener('storage', listener);
    },
  };
};

export function useMode(): { mode: Mode; setMode(mode: Mode): void } {
  const { mode, setMode } = useColorScheme();
  return { mode: modeOf(mode), setMode };
}
