/** The app: the session, the texts in the person's language, then the routes. */
import type { ReactNode } from 'react';
import { chooseLocale } from './i18n';
import { I18nProvider } from './i18n/provider';
import { type PluginHost, PluginsProvider } from './plugins/load';
import { AppRoutes } from './routing/routes';
import { SessionProvider, useSessionLoading } from './session/session';
import { ConfirmProvider } from './settings/confirm';
import { OutsideFrame } from './shell/frame';
import { NewVersion } from './shell/new-version';
import { AppTheme } from './theme/provider';
import { Loaded } from './ui/loaded';
import { Main } from './ui/page';

export interface AppProps {
  /** The `fetch` to send with (tests). */
  fetchImpl?: typeof fetch;
  /** Where the plugins go (tests); by default core's default registry. */
  plugins?: PluginHost;
}

/** The providers every page is under. */
export function AppProviders(props: AppProps & { children: ReactNode }) {
  return (
    <SessionProvider fetchImpl={props.fetchImpl}>
      <Localized>
        <AppTheme>
          <PluginsProvider host={props.plugins}>
            <Started>
              <ConfirmProvider>{props.children}</ConfirmProvider>
            </Started>
          </PluginsProvider>
        </AppTheme>
      </Localized>
    </SessionProvider>
  );
}

export function App(props: AppProps) {
  return (
    <AppProviders {...props}>
      <NewVersion />
      <AppRoutes />
    </AppProviders>
  );
}

/** The texts in the person's language and zone, else the browser's language. */
function Localized(props: { children: ReactNode }) {
  const { session } = useSessionLoading();
  const browser = typeof navigator === 'undefined' ? [] : navigator.languages;
  const tag = chooseLocale(session?.user.locale ?? null, browser);
  return (
    <I18nProvider tag={tag} timeZone={session?.user.time_zone ?? undefined}>
      {props.children}
    </I18nProvider>
  );
}

/** Nothing but a page that loads until the status is read; afterwards the pages stay mounted. */
function Started(props: { children: ReactNode }) {
  const { status, problem, reload } = useSessionLoading();
  if (status) return <>{props.children}</>;
  if (problem) {
    return (
      <OutsideFrame>
        <Main>
          <Loaded loading={false} problem={problem} reload={() => void reload()}>
            {null}
          </Loaded>
        </Main>
      </OutsideFrame>
    );
  }
  return (
    <Main>
      <Loaded loading problem={null} reload={() => undefined}>
        {null}
      </Loaded>
    </Main>
  );
}
