/**
 * A workspace page's address: `?view=timeline|calendar|list`, or `today` where the workspace
 * offers it, and for the timeline and the calendar the scale (`scale=week`) and the date
 * (`date=2026-12-14`) the view shows, and for the calendar whose bookings (`resources=<id>,<id>`), so a link or a
 * reload opens the same place. What it can't read it drops. The scales are the elements' (a test pins them).
 */
export type WorkspaceView = 'timeline' | 'calendar' | 'list' | 'today';

export interface WorkspaceUrl {
  view: WorkspaceView;
  scale: string | null;
  date: string | null;
  /** The resources picked in the calendar; absent for all of them. */
  resources?: readonly string[];
}

/** The views every workspace has; `today` joins them where `views.host.today` is on (`offeredViews`). */
export const WORKSPACE_VIEWS: readonly WorkspaceView[] = ['timeline', 'calendar', 'list'];

/** The views a workspace offers. */
export function offeredViews(today: boolean): readonly WorkspaceView[] {
  return today ? [...WORKSPACE_VIEWS, 'today'] : WORKSPACE_VIEWS;
}

export const TIMELINE_SCALES = ['day', 'week', 'month', 'year'] as const;
export const CALENDAR_SCALES = [...TIMELINE_SCALES, 'agenda'] as const;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether `text` is a real calendar date (`2026-02-29` isn't). */
function realDate(text: string): boolean {
  const match = DATE.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function scalesOf(view: WorkspaceView): readonly string[] {
  if (view === 'timeline') return TIMELINE_SCALES;
  if (view === 'calendar') return CALENDAR_SCALES;
  return [];
}

/**
 * The page's state from its query, among the views `offered`. Without a view it opens the person's `remembered` one,
 * else on a narrow screen Today where offered, else the workspace's `views.default` (`start`), else the timeline; a
 * narrow screen opens the calendar instead of a timeline.
 */
export function readWorkspaceUrl(
  search: URLSearchParams,
  narrow: boolean,
  start: WorkspaceView | null = null,
  offered: readonly WorkspaceView[] = WORKSPACE_VIEWS,
  remembered: WorkspaceView | null = null,
): WorkspaceUrl {
  const known = (view: string | null) => offered.find((item) => item === view) ?? null;
  const first = known(start) ?? 'timeline';
  const view =
    known(search.get('view')) ??
    known(remembered) ??
    (narrow && offered.includes('today') ? 'today' : null) ??
    (narrow && first === 'timeline' ? 'calendar' : first);
  if (view === 'list' || view === 'today') return { view, scale: null, date: null };
  const scale = search.get('scale');
  const date = search.get('date');
  const picked = view === 'calendar' ? [...new Set((search.get('resources') ?? '').split(',').filter(Boolean))] : [];
  return {
    view,
    scale: scale && scalesOf(view).includes(scale) ? scale : null,
    date: date && realDate(date) ? date : null,
    ...(picked.length > 0 ? { resources: picked } : {}),
  };
}

/** The query for `state`: the view always; the scale, the date and the resources when set and of that view. */
export function writeWorkspaceUrl(state: WorkspaceUrl): URLSearchParams {
  const search = new URLSearchParams({ view: state.view });
  if (state.view === 'list' || state.view === 'today') return search;
  if (state.scale) search.set('scale', state.scale);
  if (state.date) search.set('date', state.date);
  if (state.view === 'calendar' && state.resources?.length) search.set('resources', state.resources.join(','));
  return search;
}
