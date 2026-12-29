/** The app's theme for every page, with MUI's texts in the app's language (inside `Localized`). */
import createCache from '@emotion/cache';
import { CacheProvider } from '@emotion/react';
import CssBaseline from '@mui/material/CssBaseline';
import { ThemeProvider } from '@mui/material/styles';
import { type ReactNode, useMemo } from 'react';
import { useI18n } from '../i18n/provider';
import { MODE_KEY, modeStorage } from './mode';
import { appTheme } from './theme';

/**
 * Where MUI's styles go. `speedy` inserts each rule through the CSSOM into an empty `<style>`: the content security
 * policy allows that one by its hash and refuses a `<style>` with text, so without it no rule would apply
 * (js/e2e/tests-app/policy.spec.ts pins it). While developing and in unit tests the rules stay readable text. `prepend`:
 * first in the head, so the app's own files win where both say something about an element.
 */
const cache = createCache({ key: 'mui', prepend: true, speedy: import.meta.env.PROD });

export function AppTheme(props: { children: ReactNode }) {
  const { language } = useI18n();
  const theme = useMemo(() => appTheme(language), [language]);
  return (
    <CacheProvider value={cache}>
      {/* `noSsr`: the mode is known in the first render. Turning transitions off for a change of the mode, MUI's
          `disableTransitionOnChange`, stays off: it adds a `<style>` with text. */}
      <ThemeProvider theme={theme} defaultMode="system" modeStorageKey={MODE_KEY} storageManager={modeStorage} noSsr>
        <CssBaseline />
        {props.children}
      </ThemeProvider>
    </CacheProvider>
  );
}
