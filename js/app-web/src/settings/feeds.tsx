/**
 * Around the list of calendar feeds (the `ics` plugin's panel, settings/panel.tsx): what a feed can be made of, a button
 * for each page that has "Subscribe", of the products the person sees and of the workspaces without one. It asks in a
 * dialog over the list, and makes the feed that page's own "Subscribe" makes:
 *
 * - a calendar or timeline: the plugin's toolbar action, or a host's under the same id, with what a view gives it;
 * - Rooms: the same for every room, called like the page (products/equipment/plan-actions.ts);
 * - All bookings: the same for all that Equipment books, called like the page;
 * - My bookings and My schedule: their own dialog (products/parts/subscribe.tsx).
 *
 * The list is read again as soon as the feed is made, under the dialog that shows its address once. Then the page says
 * what was made, and the focus goes to the feed. As the buttons are right here, the app's own `ui.ics.feeds_none` says
 * only that there are no feeds: the library's leads to a view's toolbar.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { ActionContribution, ToastKind, ViewContext, Workspace, WorkspaceAction } from '@open-scheduler/core';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { StatusLine } from '../admin/status-line';
import { problemOf, unwrap } from '../api/problems';
import { type I18n, useI18n } from '../i18n/provider';
import { usePluginDialogs } from '../plugins/dialog';
import { nameOf, usePlugins } from '../plugins/load';
import { forFeed, itemsFeed, roomsFeed } from '../products/equipment/plan-actions';
import { readRooms } from '../products/equipment/rooms';
import { feedsThrough, SUBSCRIBE } from '../products/parts/feed-action';
import { runAction } from '../products/parts/run-action';
import { SubscribeDialog } from '../products/parts/subscribe';
import { readPlanning } from '../products/planning/data';
import { type Shell, useShell } from '../products/shell-data';
import { ProductWords } from '../products/words';
import { useClients } from '../session/session';
import { useFocusRow } from '../ui/focus-row';
import { Notice } from '../ui/notice';

/** The panel's id, as its plugin gives it. */
export const FEEDS_PANEL = 'ics.feeds';

/** Whose "Subscribe" a page has: a view's toolbar's, that of Rooms, of All bookings, or of a page of one's own. */
type Way = 'view' | 'rooms' | 'items' | OwnPage;
type OwnPage = 'bookings' | 'schedule';

/** What the feed of a page of one's own holds, in its product's words. */
const OWN: Readonly<Record<OwnPage, string>> = {
  bookings: 'app.equipment.bookings.feed',
  schedule: 'app.planning.mine.feed',
};
const isOwn = (way: Way): way is OwnPage => way in OWN;

/** The products' own pages with "Subscribe"; of the generic ones, each timeline and calendar has it. */
const PAGES: ReadonlyMap<unknown, Way> = new Map([
  ['leave.calendar', 'view'],
  ['equipment.calendar', 'rooms'],
  ['equipment.bookings', 'bookings'],
  ['equipment.all', 'items'],
  ['planning.home', 'view'],
  ['planning.mine', 'schedule'],
]);
const VIEWS: ReadonlySet<unknown> = new Set(['timeline', 'calendar']);

interface Place {
  readonly key: string;
  readonly way: Way;
  readonly workspace: string;
  /** What its button says. */
  readonly text: string;
  /** Its page's name. */
  readonly title: string;
  /** Whether the person may book there for others: a hint. */
  readonly bookOthers: boolean;
}

interface Feed {
  readonly id: string;
  readonly name: string;
}

/** What a place's button has from the page around it. */
interface Making {
  readonly organization: string;
  readonly action: ActionContribution<ViewContext> | undefined;
  /** Before anything is asked; false while another place's button is still at it. */
  start(): boolean;
  /** The feed is made: the list is read again. */
  made(feed: Feed): void;
  /** Nothing is open any more, whether a feed was made or not. */
  finish(): void;
  tell(message: string, kind?: ToastKind): void;
  reload(): Promise<void>;
}

const Places = styled('ul')({
  display: 'flex',
  flexWrap: 'wrap',
  gap: 8,
  margin: '8px 0 0',
  padding: 0,
  listStyle: 'none',
});

function placesOf(shell: Shell, t: I18n['t']): Place[] {
  const products = shell.shown.flatMap(({ product, workspace, pages, bookOthers }) =>
    pages.flatMap(({ id, label, delivery }): Place[] => {
      const way = delivery.kind === 'generic' ? VIEWS.has(delivery.view) && 'view' : PAGES.get(delivery.page);
      if (!way) return [];
      const title = nameOf(t, label, 'page');
      const text = t('app.settings.feeds.place', { product: nameOf(t, product.name, 'product'), page: title });
      return [{ key: `${product.id}\n${id}`, way, workspace, text, title, bookOthers }];
    }),
  );
  const others = shell.others.map(
    ({ id, name }): Place => ({ key: id, way: 'view', workspace: id, text: name, title: name, bookOthers: false }),
  );
  return [...products, ...others];
}

/** What a view gives its toolbar's actions, for `place`; `space`: its workspace, once known. */
function contextOf(
  place: Place,
  space: { workspace: Workspace; actions?: readonly WorkspaceAction[] } | undefined,
  parts: Pick<ViewContext, 'client' | 'translator' | 'toast' | 'dialog' | 'reload'>,
): ViewContext {
  return {
    ...parts,
    workspaceId: place.workspace,
    workspace: space && structuredClone(space.workspace),
    actions: [...(space?.actions ?? (place.bookOthers ? (['book_others'] as const) : []))],
    range: null,
    t: (code, params) => parts.translator.t(code, params),
  };
}

/** `children`: the panel; `reload` has it read its list again, and answers when it has. */
export function Feeds(props: { organization: string; reload(): Promise<void>; children: ReactNode }) {
  const { organization, reload } = props;
  const { t, translator } = useI18n();
  const { library } = useClients();
  const id = useId();
  const shell = useShell();
  const { registry, server } = usePlugins(organization);
  const line = useRef<HTMLParagraphElement>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'warning' | 'error'; text: string } | null>(null);
  /** Counts the lists read after a feed was made. */
  const [reads, setReads] = useState(0);
  const focusRow = useFocusRow(reads, line);
  const busy = useRef(false);
  const last = useRef<{ feed: Feed; read: Promise<void> } | null>(null);

  const making: Making = {
    organization,
    action: registry.list('toolbarActions', server?.names).find((action) => action.id === SUBSCRIBE),
    start() {
      if (busy.current) return false;
      busy.current = true;
      setSaid(null);
      setNotice(null);
      return true;
    },
    made(feed) {
      const read = reload();
      if (busy.current) last.current = { feed, read };
      // Its dialog was closed before the answer came: the focus is elsewhere already.
      else setSaid(t('app.settings.feeds.made', { name: feed.name }));
    },
    finish() {
      busy.current = false;
      const made = last.current;
      last.current = null;
      if (!made) return;
      setSaid(t('app.settings.feeds.made', { name: made.feed.name }));
      focusRow(made.feed.id);
      void made.read.then(() => setReads((before) => before + 1));
    },
    tell(message, kind = 'info') {
      if (kind === 'info') setSaid(message);
      else setNotice({ kind, text: message });
    },
    reload,
  };
  /** Whether the action shows there, as a view asks it. */
  const offers = (place: Place): boolean => {
    const { action } = making;
    if (!action) return false;
    const parts = { client: library, translator, toast: () => undefined, dialog: async () => null, reload };
    const ctx = contextOf(place, shell?.spaces.get(place.workspace), parts);
    return registry.attempt(action, () => action.visible === undefined || Boolean(action.visible(ctx))) === true;
  };
  // The pages' names are their plugins' texts: until those are read, there would only be their codes to show.
  const places = shell?.settled ? placesOf(shell, t).filter((place) => isOwn(place.way) || offers(place)) : [];
  return (
    <>
      <StatusLine ref={line}>{said}</StatusLine>
      {props.children}
      {places.length > 0 && (
        <Box sx={{ mt: 3 }}>
          <Typography id={id} variant="subtitle2" component="h2">
            {t('app.settings.feeds.make')}
          </Typography>
          <Places aria-labelledby={id}>
            {places.map((place) => (
              <li key={place.key}>
                <ProductWords workspace={place.workspace}>
                  <PlaceButton place={place} making={making} />
                </ProductWords>
              </li>
            ))}
          </Places>
          {notice && (
            <Box sx={{ mt: 1.5 }}>
              <Notice kind={notice.kind} role={notice.kind === 'error' ? 'alert' : 'status'}>
                {notice.text}
              </Notice>
            </Box>
          )}
        </Box>
      )}
    </>
  );
}

/** A place's button with its dialogs, in its product's words. */
function PlaceButton({ place, making }: { place: Place; making: Making }) {
  const { t, tag, translator } = useI18n();
  const { library, products } = useClients();
  const spaces = useShell()?.spaces;
  const { dialog, dialogs } = usePluginDialogs();
  const [reading, setReading] = useState(false);
  const [own, setOwn] = useState(false);
  const page = useRef(new AbortController());
  useEffect(() => {
    const here = new AbortController();
    page.current = here;
    return () => here.abort();
  }, []);

  const read = (signal: AbortSignal) =>
    unwrap(
      library.GET('/v1/workspaces/{workspace_id}', { params: { path: { workspace_id: place.workspace } }, signal }),
    );

  const run = async (action: ActionContribution<ViewContext>) => {
    const { signal } = page.current;
    setReading(true);
    try {
      // The shell has a first page of the workspaces.
      const space = spaces?.get(place.workspace) ?? { workspace: await read(signal) };
      const client = feedsThrough(library, async (body, send) => {
        const answer = await send(body);
        if (answer.data) making.made({ id: answer.data.id, name: answer.data.name });
        return answer;
      });
      const { tell: toast, reload } = making;
      let ctx = contextOf(place, space, { client, translator, toast, dialog, reload });
      if (place.way === 'rooms') {
        const rooms = await readRooms({ library, products }, place.workspace, tag, signal);
        // As the page has it; and a feed of no rooms would be one of all that is booked there.
        if (!rooms.some((room) => room.offered)) return making.tell(t('app.equipment.rooms.none'), 'warning');
        ctx = forFeed(ctx, roomsFeed(t, place.title, rooms));
      }
      if (place.way === 'items') ctx = forFeed(ctx, itemsFeed(t, place.title));
      setReading(false);
      await runAction(action, ctx);
    } catch (error) {
      if (signal.aborted) return;
      const found = problemOf(error);
      if (!found.handled) making.tell(translator.formatProblem(found.problem), 'error');
    } finally {
      setReading(false);
      making.finish();
    }
  };

  /** Nobody in People is planned for nothing: their feed would stay empty. */
  const openSchedule = async () => {
    const { signal } = page.current;
    let opens = false;
    setReading(true);
    try {
      opens = (await readPlanning(products, signal)).ownPerson !== null;
      if (opens) setOwn(true);
      else making.tell(t('app.planning.mine.notInPeople'), 'warning');
    } catch (error) {
      if (signal.aborted) return;
      const found = problemOf(error);
      if (!found.handled) making.tell(translator.formatProblem(found.problem), 'error');
    } finally {
      setReading(false);
      if (!opens) making.finish();
    }
  };

  const press = () => {
    if (!making.start()) return;
    if (place.way === 'bookings') setOwn(true);
    else if (place.way === 'schedule') void openSchedule();
    else if (making.action) void run(making.action);
  };
  return (
    <>
      <Button
        aria-haspopup="dialog"
        aria-busy={reading || undefined}
        startIcon={reading && <CircularProgress aria-hidden color="inherit" size={16} />}
        onClick={press}
      >
        {place.text}
      </Button>
      {dialogs}
      {own && isOwn(place.way) && (
        <SubscribeDialog
          organization={making.organization}
          workspace={place.workspace}
          name={place.title}
          intro={t(OWN[place.way])}
          onMade={making.made}
          onClose={() => {
            setOwn(false);
            making.finish();
          }}
        />
      )}
    </>
  );
}
