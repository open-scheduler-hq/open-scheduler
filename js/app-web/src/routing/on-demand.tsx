/**
 * Pages whose script comes when one of them is opened, an area of the app at a time: `pagesOf(() => import(…))` gives
 * the area, and that gives each of its pages for the routes. What is around the page (the frame, the area's menu)
 * stands while the script comes; the page's heading takes the focus when it is drawn, as any page's does; and once the
 * area is here, its other pages are there at once.
 *
 * Not `React.lazy`: that keeps a failure for good, and shows each further page of an area loading once more. A script
 * can fail to come: without a connection, or in a tab left open while the server was updated, whose old files are gone.
 * Then the page says so and offers "Try again", which asks for the script again; where only the script is missing and
 * the server answers, it loads the app anew, since nothing else brings the new version's files (and since a browser may
 * remember that a script failed). Never by itself: a file missing for good would reload the page without end.
 */
import Button from '@mui/material/Button';
import { type ComponentType, useEffect, useState } from 'react';
import { unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { PRELOAD_ERROR } from '../shell/new-version';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';

/** How many areas are being asked for. */
let asked = 0;

/**
 * The app's banner says that a new version is there when a part is missing (shell/new-version.tsx). While an area is
 * asked for, its page says what is wrong itself. Listened to from the start, so before the banner: a browser asks the
 * window's listeners in the order they came, whatever phase they are for.
 */
window.addEventListener(PRELOAD_ERROR, (event) => {
  if (asked === 0) return;
  event.preventDefault();
  event.stopImmediatePropagation();
});

/** An area: its pages once they are here, and the asking for them. */
interface Area<Pages> {
  here(): Pages | null;
  /** Asks once however many pages wait for it; after a failure, again. */
  bring(): Promise<Pages>;
}

function areaOf<Pages extends object>(load: () => Promise<Pages | undefined>): Area<Pages> {
  let here: Pages | null = null;
  let coming: Promise<Pages> | null = null;
  async function ask(): Promise<Pages> {
    asked += 1;
    try {
      const pages = await load();
      // What Vite's import gives once somebody has said that the missing part is dealt with.
      if (!pages) throw new Error("a part of the app didn't load");
      here = pages;
      return pages;
    } finally {
      asked -= 1;
      coming = null;
    }
  }
  return {
    here: () => here,
    bring: () => {
      coming ??= ask();
      return coming;
    },
  };
}

/** The area `load` imports: a function that gives one of its pages, as a component for a route. */
export function pagesOf<Pages extends object>(load: () => Promise<Pages | undefined>) {
  const area = areaOf(load);
  return (pick: (pages: Pages) => ComponentType): ComponentType =>
    () => <OnDemand area={area} pick={pick} />;
}

function OnDemand<Pages extends object>(props: { area: Area<Pages>; pick: (pages: Pages) => ComponentType }) {
  const { area } = props;
  const { app } = useClients();
  const [pages, setPages] = useState(area.here);
  const [failed, setFailed] = useState(false);
  /** Whether "Try again" was pressed: only then may the app be loaded anew. */
  const [again, setAgain] = useState(false);
  useEffect(() => {
    if (pages || failed) return;
    let open = true;
    const wait = async () => {
      try {
        const arrived = await area.bring();
        if (open) setPages(arrived);
        return;
      } catch {
        // Said below, or put right by loading the app anew.
      }
      const updated = open && again && (await answers(app));
      // Gone on to another page by then: that one stays as it is.
      if (!open) return;
      if (updated) window.location.reload();
      else setFailed(true);
    };
    void wait();
    return () => {
      open = false;
    };
  }, [area, pages, failed, again, app]);

  if (pages) {
    const Shown = props.pick(pages);
    return <Shown />;
  }
  if (failed) {
    return (
      <NotLoaded
        onRetry={() => {
          setAgain(true);
          setFailed(false);
        }}
      />
    );
  }
  return (
    <main className="page">
      <Loaded loading problem={null} reload={() => undefined}>
        {null}
      </Loaded>
    </main>
  );
}

/** Whether the server can be reached. */
async function answers(app: ReturnType<typeof useClients>['app']): Promise<boolean> {
  try {
    await unwrap(app.GET('/v1/status'));
    return true;
  } catch {
    return false;
  }
}

function NotLoaded(props: { onRetry(): void }) {
  const { t } = useI18n();
  return (
    <Page title={t('app.notLoaded.title')}>
      <Notice
        kind="error"
        action={
          <Button size="small" variant="text" onClick={props.onRetry}>
            {t('app.retry')}
          </Button>
        }
      >
        {t('app.notLoaded.text')}
      </Notice>
    </Page>
  );
}
