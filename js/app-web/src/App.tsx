/** The app: the session, the texts in the person's language, then the routes. */
import type { ReactNode } from 'react';
import { Localized, WithTexts } from './i18n/localized';
import { type PluginHost, PluginsProvider } from './plugins/load';
import { AppRoutes } from './routing/routes';
import { SessionProvider, useSessionLoading } from './session/session';
import { ConfirmProvider } from './settings/confirm';
import { OutsideFrame } from './shell/frame';
import { NewVersion } from './shell/new-version';
import { AppTheme } from './theme/provider';
import { Loaded } from './ui/loaded';
import { LoadingPage } from './ui/loading-page';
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
          <WithTexts>
            <PluginsProvider host={props.plugins}>
              <Started>
                <ConfirmProvider>{props.children}</ConfirmProvider>
              </Started>
            </PluginsProvider>
          </WithTexts>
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
  return <LoadingPage />;
}
