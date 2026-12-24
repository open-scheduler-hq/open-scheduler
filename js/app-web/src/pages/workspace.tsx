/**
 * A workspace (`/o/:org/w/:id`): its name, a switch between the timeline, the calendar and the
 * list, "New booking", and the view. The view's scale and date live in the address (replaced, not pushed); the
 * filter is kept across the views. The elements' refused requests go through the app's connection, which ends the
 * session or moves the page where it should; what it leaves shows in a line under the view. When the workspace has
 * quotas, the person's own balances show above the view, and the new-booking dialog shows the balances of the one
 * resource the form books beside it. `?book=<resource>` (a resource's page's "Book") opens the
 * new-booking dialog with that resource picked, and closing it drops `book` from the address. Without a view in the
 * address the page starts at the person's last view of this workspace, else at the workspace's `views.default`; without
 * a scale the elements start at its `views.range` themselves. With `views.host.today` the switch
 * has "Today": the list of today's bookings in the workspace's zone, by type and then resource, where a phone starts.
 * An assistant's proposal (`?proposal=`) that is gone says so and leaves the address; one that can't be read for
 * another reason (a 5xx, the network) says why and offers "Try again", keeping the address.
 */
import type { Filter, Problem } from '@open-scheduler/core';
import { Balances, BookingForm, BookingList, Timeline } from '@open-scheduler/react';
import { Calendar } from '@open-scheduler/react/calendar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { unwrap } from '../api/problems';
import type { AiProposeOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { useNarrow } from '../shell/narrow';
import { Dialog } from '../ui/dialog';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { BookIt, draftLine } from './book-it';
import { NotFound } from './not-found';
import { CancelProposal, useDiscard, useProposal } from './proposal';
import { browserStorage, readRememberedView, rememberView } from './remembered-view';
import { useWorkspaceBalances } from './workspace-balances';
import { useWorkspaceToday } from './workspace-today';
import { offeredViews, readWorkspaceUrl, type WorkspaceView, writeWorkspaceUrl } from './workspace-url';

export const API_BASE = '/api';

type Refused = CustomEvent<{ problem: Problem; message: string }>;
type ViewChanged = CustomEvent<{ view: string; date: string }>;

/**
 * `/o/<org>/w/<workspace>`, or a product's generic page (M10 spec §2.4): `workspace` its product's workspace, whose
 * zone its times are in, `view` the one view it shows (no switch; a timeline, as the calendar on a phone), `title` its
 * heading.
 */
export function WorkspacePage(props: { workspace?: string; view?: WorkspaceView; title?: string } = {}) {
  const { t, tag, translator } = useI18n();
  const params = useParams();
  const id = props.workspace ?? params.workspace ?? '';
  const org = params.org ?? '';
  const navigate = useNavigate();
  const { library, ai, connection } = useClients();
  const { session } = useSession();
  const user = session?.user.id ?? '';
  const narrow = useNarrow();
  const [search, setSearch] = useSearchParams();
  const [filter, setFilter] = useState<Filter | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const bookFor = search.get('book');
  const [creating, setCreating] = useState(bookFor !== null);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [proposal, setProposal] = useState<Pick<AiProposeOut, 'draft' | 'labels'> | null>(null);
  // An assistant's proposal the address names, and the one the open form came from.
  const proposalId = search.get('proposal');
  const asked = useProposal(proposalId);
  const [fromAssistant, setFromAssistant] = useState<string | null>(null);
  const opened = useRef<string | null>(null); // shown once: the address drops `proposal` a render after it closes
  const discard = useDiscard();
  // "Describe it" shows when the organization's AI books; absent without the plugin.
  const aiStatus = useApi((signal) => unwrap(ai.GET('/v1/plugins/ai/status', { signal })), [ai]);
  const bookingAi = aiStatus.data?.booking === true;
  const balances = useWorkspaceBalances(id);
  const booked = balances.quotas && picked.length === 1 ? (picked[0] ?? null) : null;
  const state = useApi(
    (signal) =>
      unwrap(library.GET('/v1/workspaces/{workspace_id}', { params: { path: { workspace_id: id } }, signal })),
    [library, id],
  );
  const views = state.data?.views;
  const offered = props.view ? [props.view] : offeredViews(views?.host?.today === true);
  const remembered = readRememberedView(browserStorage(), user, id, offered);
  const url = readWorkspaceUrl(search, narrow, props.view ?? views?.default ?? null, offered, remembered);
  const askedView = search.get('view');
  const today = useWorkspaceToday(state.data?.time_zone ?? null);

  // A view the address names is the one shown last: remembered, as one the switch shows (decision 18).
  useEffect(() => {
    if (state.data && askedView === url.view) rememberView(browserStorage(), user, id, url.view);
  }, [state.data, askedView, url.view, user, id]);

  const getHeaders = useCallback(() => connection.headers(), [connection]);
  const refused = useCallback(
    async (event: Refused) => {
      const { problem, message: text } = event.detail;
      const answer = await connection.answered(problem.status, problem);
      if (answer !== 'handled') setMessage(text);
    },
    [connection],
  );
  const viewChanged = (event: ViewChanged) => {
    const { view, date } = event.detail;
    if (url.view === 'list' || (view === url.scale && date === url.date)) return;
    setSearch(writeWorkspaceUrl({ ...url, scale: view, date }), { replace: true });
  };
  /** Drops `book` and `proposal` from the address, those it has. */
  const dropParameters = () => {
    if (bookFor === null && proposalId === null) return;
    const next = new URLSearchParams(search);
    next.delete('book');
    next.delete('proposal');
    setSearch(next, { replace: true });
  };
  /** Closes the form; `done` also ends the assistant's proposal it came from (saved, or closed with its Close). */
  const closeForm = (done: boolean) => {
    if (done && fromAssistant) void discard(fromAssistant);
    setCreating(false);
    setProposal(null);
    setFromAssistant(null);
    setPicked([]);
    dropParameters();
  };

  // A proposal opens where it belongs: its own workspace's page, the booking form with its draft (decision 14).
  const found = asked.data;
  useEffect(() => {
    if (!found || !proposalId) return;
    if (found.workspace_id !== id) {
      const where = `/o/${encodeURIComponent(org)}/w/${encodeURIComponent(found.workspace_id)}`;
      navigate(`${where}?proposal=${encodeURIComponent(proposalId)}`, { replace: true });
      return;
    }
    if (found.kind !== 'booking' || !found.draft || opened.current === found.id) return;
    opened.current = found.id;
    setProposal({ draft: found.draft, labels: found.labels });
    setFromAssistant(found.id);
    setCreating(true);
  }, [found, proposalId, id, org, navigate]);
  const gone = proposalId !== null && asked.problem?.status === 404;
  useEffect(() => {
    if (!gone) return;
    setMessage(t('app.proposal.gone'));
    const next = new URLSearchParams(search);
    next.delete('proposal');
    setSearch(next, { replace: true });
  }, [gone, t, search, setSearch]);
  const unreadProposal = proposalId !== null && asked.problem && asked.problem.status !== 404 ? asked.problem : null;
  const cancelling = found?.kind === 'cancel' && found.workspace_id === id && proposalId === found.id ? found : null;
  const show = (view: WorkspaceView) => {
    setMessage(null);
    setSearch(writeWorkspaceUrl({ ...url, view }), { replace: false });
  };

  if (state.problem?.status === 404) return <NotFound />;
  const workspace = state.data;
  // A product's page shows its times in the product's zone, its workspace's, as the product's own pages do (M10 spec
  // §6.3); a workspace of the organization's own, in the person's (the elements' default: the workspace's).
  const zone = props.workspace !== undefined ? workspace?.time_zone : translator.timeZone;
  const common = {
    workspace: id,
    apiBase: API_BASE,
    locale: tag,
    timeZone: zone,
    theme: 'auto' as const,
    getHeaders,
    filter,
    className: 'workspace-view',
    onFilterChange: (event: CustomEvent<{ filter: Filter }>) => setFilter(event.detail.filter),
    onError: refused,
    onBookingRejected: refused,
  };
  return (
    <Page
      title={props.title ?? workspace?.name ?? (state.problem ? t('app.workspace.title') : t('app.loading'))}
      className="workspace-page"
    >
      <Loaded loading={state.loading} problem={state.problem} reload={state.reload}>
        {workspace?.description && <p className="workspace-description">{workspace.description}</p>}
        <div className="workspace-toolbar">
          <fieldset className="view-switch" hidden={props.view !== undefined}>
            <legend className="visually-hidden">{t('app.workspace.views')}</legend>
            {offered.map((view) => (
              <button
                key={view}
                type="button"
                className="button"
                aria-pressed={url.view === view}
                onClick={() => show(view)}
              >
                {t(`app.workspace.view.${view}`)}
              </button>
            ))}
          </fieldset>
          <button type="button" className="button primary" onClick={() => setCreating(true)}>
            {t('app.workspace.newBooking')}
          </button>
        </div>
        {bookingAi && (
          <BookIt
            key={id}
            workspace={id}
            onDraft={(answer) => {
              if (creating) return; // the person opened the form meanwhile: their form stays as it is
              setProposal(answer);
              setFromAssistant(null);
              setCreating(true);
            }}
          />
        )}
        {balances.own && (
          <Balances
            workspace={id}
            resource={balances.own}
            apiBase={API_BASE}
            locale={tag}
            theme="auto"
            getHeaders={getHeaders}
            live
            bridgeDays
            className="workspace-balances"
            onError={refused}
          />
        )}
        {url.view === 'timeline' && <Timeline {...common} {...scaleAndDate(url)} onViewChange={viewChanged} />}
        {url.view === 'calendar' && <Calendar {...common} {...scaleAndDate(url)} onViewChange={viewChanged} />}
        {url.view === 'list' && <BookingList {...common} />}
        {url.view === 'today' && today && <TodayList common={common} today={today} />}
        {unreadProposal && (
          <div className="read-problem">
            <p role="alert">{t('app.proposal.unread', { reason: translator.formatProblem(unreadProposal) })}</p>
            <button type="button" className="button" onClick={asked.reload}>
              {t('app.retry')}
            </button>
          </div>
        )}
        <p className="view-message" role="status">
          {message}
        </p>
        {creating && (
          <Dialog
            title={t('app.workspace.newBooking')}
            onClose={() => closeForm(false)}
            className={booked ? 'booking-dialog with-balances' : 'booking-dialog'}
            maxWidth={booked ? 'md' : 'sm'}
            narrowWith=".booking-balances[hidden]"
          >
            {fromAssistant && <p className="proposal-intro">{t('app.proposal.intro')}</p>}
            {proposal && workspace && (
              <p className="book-it-line">
                {draftLine(proposal, t, tag, workspace.time_zone, zone ?? workspace.time_zone)}
              </p>
            )}
            <div className="booking-dialog-body">
              <BookingForm
                workspace={id}
                apiBase={API_BASE}
                locale={tag}
                timeZone={zone}
                theme="auto"
                getHeaders={getHeaders}
                {...(bookFor && !proposal ? { resources: [bookFor] } : {})}
                {...(proposal?.draft ? { draft: proposal.draft } : {})}
                onClose={() => closeForm(true)}
                onBookingSaved={() => closeForm(true)}
                onSeriesSaved={() => closeForm(true)}
                onDraftChange={(event) => setPicked(event.detail.resources)}
                onError={refused}
              />
              {booked && (
                <Balances
                  key={booked}
                  workspace={id}
                  resource={booked}
                  apiBase={API_BASE}
                  locale={tag}
                  theme="auto"
                  getHeaders={getHeaders}
                  className="booking-balances"
                />
              )}
            </div>
          </Dialog>
        )}
        {cancelling && (
          <CancelProposal
            key={cancelling.id}
            proposal={cancelling}
            onClose={dropParameters}
            onDone={(text) => {
              dropParameters();
              setMessage(text);
            }}
          />
        )}
      </Loaded>
    </Page>
  );
}

/**
 * Today's bookings (decision 16): in the workspace's own zone, which a list without `timeZone` shows and reads its
 * dates in, sorted by type and then resource. Private types show as their label, as the list does anywhere.
 */
function TodayList(props: { common: Record<string, unknown> & { timeZone?: string }; today: string }) {
  const { timeZone: _shown, ...common } = props.common;
  return <BookingList {...common} from={props.today} to={props.today} sort={TODAY_SORT} />;
}

const TODAY_SORT = ['typeName', 'resources'] as const;

/** The scale and the date to open at, only those the address names (`as never`: each view checks its own). */
function scaleAndDate(url: { scale: string | null; date: string | null }) {
  return {
    ...(url.scale ? { view: url.scale as never } : {}),
    ...(url.date ? { date: url.date } : {}),
  };
}
