/**
 * A workspace page's address (part F plan, Task 9): `?view=timeline|calendar|list`, and for the timeline and the
 * calendar the scale (`scale=week`) and the date (`date=2026-12-14`) the view shows, so a link or a reload opens
 * the same place. What it can't read it drops. The scales are the elements' (a test pins them).
 */
export type WorkspaceView = 'timeline' | 'calendar' | 'list';

export interface WorkspaceUrl {
  view: WorkspaceView;
  scale: string | null;
  date: string | null;
}

export const WORKSPACE_VIEWS: readonly WorkspaceView[] = ['timeline', 'calendar', 'list'];
export const TIMELINE_SCALES: readonly string[] = ['day', 'week', 'month', 'year'];
export const CALENDAR_SCALES: readonly string[] = ['day', 'week', 'month', 'year', 'agenda'];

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
 * The page's state from its query. Without a view it starts at the workspace's `views.default` (`start`; M8 part D
 * decision 30), else the timeline; a narrow screen opens the calendar instead of a timeline.
 */
export function readWorkspaceUrl(
  search: URLSearchParams,
  narrow: boolean,
  start: WorkspaceView | null = null,
): WorkspaceUrl {
  const asked = search.get('view');
  const first = start ?? 'timeline';
  const view =
    WORKSPACE_VIEWS.find((known) => known === asked) ?? (narrow && first === 'timeline' ? 'calendar' : first);
  if (view === 'list') return { view, scale: null, date: null };
  const scale = search.get('scale');
  const date = search.get('date');
  return {
    view,
    scale: scale && scalesOf(view).includes(scale) ? scale : null,
    date: date && realDate(date) ? date : null,
  };
}

/** The query for `state`: the view always, the scale and the date when set, neither for the list. */
export function writeWorkspaceUrl(state: WorkspaceUrl): URLSearchParams {
  const search = new URLSearchParams({ view: state.view });
  if (state.view === 'list') return search;
  if (state.scale) search.set('scale', state.scale);
  if (state.date) search.set('date', state.date);
  return search;
}
