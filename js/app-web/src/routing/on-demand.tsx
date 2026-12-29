/**
 * Pages whose script comes when one of them is opened, an area of the app at a time: `pagesOf(() => import(…))` gives
 * the area, and that gives each of its pages for the routes. What is around the page (the frame, the area's menu)
 * stands while the script comes; the page's heading takes the focus when it is drawn, as any page's does; and once the
 * area is here, its other pages are there at once.
 *
 * Not `React.lazy`: that keeps a failure for good, and shows each further page of an area loading once more. When a
 * script can't come, the page says so and offers "Try again" (use-area.ts).
 */
import Button from '@mui/material/Button';
import type { ComponentType, ReactNode } from 'react';
import { useI18n } from '../i18n/provider';
import { LoadingPage } from '../ui/loading-page';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { type Area, areaOf } from './area';
import { useArea } from './use-area';

/**
 * The area `load` imports (or `load` itself, where others need it too): a function that gives one of its pages, as a
 * component for a route or a product's page. `wide`: its pages have the whole window, and so has what stands there while
 * they come.
 */
export function pagesOf<Pages extends object>(
  load: Area<Pages> | (() => Promise<Pages | undefined>),
  options: { wide?: boolean } = {},
) {
  const area = typeof load === 'function' ? areaOf(load) : load;
  const wide = options.wide ?? false;
  return <Props extends object = object>(pick: (pages: Pages) => ComponentType<Props>): ComponentType<Props> =>
    (page) => <OnDemand area={area} pick={pick} page={page} wide={wide} />;
}

function OnDemand<Pages extends object, Props extends object>(props: {
  area: Area<Pages>;
  pick(pages: Pages): ComponentType<Props>;
  page: Props;
  wide: boolean;
}) {
  const { here, failed, retry } = useArea(props.area);
  if (here) {
    const Shown = props.pick(here);
    return <Shown {...props.page} />;
  }
  if (failed) return <NotLoaded onRetry={retry} wide={props.wide} />;
  return <LoadingPage wide={props.wide} />;
}

/** What stands in the place of a page that couldn't come. */
export function NotLoaded(props: { onRetry(): void; wide?: boolean }) {
  const { t } = useI18n();
  return (
    <Page title={t('app.notLoaded.title')} wide={props.wide ?? false}>
      <Again onRetry={props.onRetry}>{t('app.notLoaded.text')}</Again>
    </Page>
  );
}

/** The same in a dialog, whose title says what it is about. */
export function PartNotLoaded(props: { onRetry(): void }) {
  const { t } = useI18n();
  return <Again onRetry={props.onRetry}>{t('app.notLoaded.part')}</Again>;
}

function Again(props: { onRetry(): void; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <Notice
      kind="error"
      action={
        <Button size="small" variant="text" onClick={props.onRetry}>
          {t('app.retry')}
        </Button>
      }
    >
      {props.children}
    </Notice>
  );
}
