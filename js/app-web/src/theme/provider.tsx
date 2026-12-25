/** The app's theme for every page, with MUI's texts in the app's language (inside `Localized`). */
import createCache from '@emotion/cache';
import { CacheProvider } from '@emotion/react';
import CssBaseline from '@mui/material/CssBaseline';
import { ThemeProvider } from '@mui/material/styles';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { type ReactNode, useMemo } from 'react';
import { useI18n } from '../i18n/provider';
import { fieldLocale, pickerLocale } from '../ui/day-format';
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
  const { language, tag } = useI18n();
  const theme = useMemo(() => appTheme(language), [language]);
  return (
    <CacheProvider value={cache}>
      {/* `noSsr`: the mode is known in the first render. Turning transitions off for a change of the mode, MUI's
          `disableTransitionOnChange`, stays off: it adds a `<style>` with text. */}
      <ThemeProvider theme={theme} defaultMode="system" modeStorageKey={MODE_KEY} storageManager={modeStorage} noSsr>
        <CssBaseline />
        <LocalizationProvider
          dateAdapter={AdapterDayjs}
          adapterLocale={pickerLocale(language, fieldLocale(tag, navigator.languages))}
        >
          {props.children}
        </LocalizationProvider>
      </ThemeProvider>
    </CacheProvider>
  );
}
