/**
 * The app in the person's language and zone, else the browser's language.
 *
 * - `Localized`: asks for the language's texts (texts.ts). When the language changes, the page stays in the one before
 *   until the new texts are here, then changes at once.
 * - `WithTexts`: the pages, once there are texts to draw them with. Texts that can't come never leave a blank page:
 *   without any, a page says so; over a page in another language, a line does, and the page stays as it is until
 *   somebody presses "Try again", which may load the app anew (routing/use-area.ts).
 */
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import { messageLanguage } from '@open-scheduler/core';
import { createContext, type ReactNode, useContext, useMemo, useState } from 'react';
import { NotLoaded } from '../routing/on-demand';
import { useArea } from '../routing/use-area';
import { useSessionLoading } from '../session/session';
import { OutsideFrame } from '../shell/frame';
import { LoadingPage } from '../ui/loading-page';
import { pageTag } from './index';
import { I18nProvider, useI18n } from './provider';
import { TEXTS } from './texts';

interface TextsState {
  /** Whether the pages can be drawn, in this language or in the one before. */
  ready: boolean;
  /** Whether the language's texts couldn't come. */
  failed: boolean;
  retry(): void;
}

const TextsContext = createContext<TextsState | null>(null);

export function Localized(props: { children: ReactNode }) {
  const { session } = useSessionLoading();
  const tag = pageTag(session?.user.locale);
  const { here, failed, retry } = useArea(TEXTS[messageLanguage(tag)]);
  /** The last tag whose texts were here. */
  const [drawn, setDrawn] = useState<string | null>(null);
  if (here && drawn !== tag) setDrawn(tag);
  const ready = here !== null || drawn !== null;
  const state = useMemo<TextsState>(() => ({ ready, failed, retry }), [ready, failed, retry]);
  return (
    <TextsContext.Provider value={state}>
      <I18nProvider tag={here ? tag : (drawn ?? tag)} timeZone={session?.user.time_zone ?? undefined}>
        {props.children}
      </I18nProvider>
    </TextsContext.Provider>
  );
}

export function WithTexts(props: { children: ReactNode }) {
  const state = useContext(TextsContext);
  if (!state) throw new Error('WithTexts needs a Localized above it');
  const { problem, reload } = useSessionLoading();
  if (!state.ready) {
    if (!state.failed) return <LoadingPage />;
    return (
      <OutsideFrame>
        <NotLoaded
          onRetry={() => {
            state.retry();
            // Without a connection, the start itself couldn't be read either: one press for both.
            if (problem) void reload();
          }}
        />
      </OutsideFrame>
    );
  }
  return (
    <>
      {state.failed && <LanguageNotLoaded onRetry={state.retry} />}
      {props.children}
    </>
  );
}

function LanguageNotLoaded(props: { onRetry(): void }) {
  const { t } = useI18n();
  return (
    <Alert
      severity="error"
      sx={{ borderRadius: 0 }}
      action={
        <Button color="inherit" variant="text" onClick={props.onRetry}>
          {t('app.retry')}
        </Button>
      }
    >
      {t('app.notLoaded.language')}
    </Alert>
  );
}
