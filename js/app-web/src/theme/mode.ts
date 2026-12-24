/**
 * Light, dark, or as the system has it (M11 spec §3). The browser remembers the choice, and other tabs follow it.
 * `public/scheme.js` reads the same place before the page is drawn.
 */
import { useColorScheme } from '@mui/material/styles';

export type Mode = 'light' | 'dark' | 'system';

/** Where the browser's storage keeps the choice. */
export const MODE_KEY = 'os-mode';

export function useMode(): { mode: Mode; setMode(mode: Mode): void } {
  const { mode, setMode } = useColorScheme();
  // Anything else in the storage reads as the system's, as in `scheme.js`.
  return { mode: mode === 'light' || mode === 'dark' ? mode : 'system', setMode };
}
