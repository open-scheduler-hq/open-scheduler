/**
 * Following a workspace's `views` (M8 spec §5.2; part D plan decision 21): an element's own attribute wins, then the
 * workspace's `views`, then the element's defaults; a later read with other `views` changes only what the user hasn't
 * picked in the toolbar. Pure, so it's tested without Bryntum; `<os-timeline>` applies what it answers.
 */
import type { UtilizationMode, Workspace } from '@open-scheduler/core';
import { VIEWS, type View } from './options';

type WorkspaceViews = NonNullable<Workspace['views']>;

export interface ViewsState {
  /** What the page (an attribute) or the user (the toolbar) set, which `views` leaves alone. */
  picked: { view: boolean; groupBy: boolean; utilization: boolean };
  view: View;
  groupBy: string;
  /** The key of the `views` followed last; undefined before the first read. */
  followed: string | undefined;
  /** The page's day: its `date` attribute, or today. The first read's range opens there (final review I2). */
  date: Date;
  /** A moment of the period shown now, for a later change of range. */
  anchor: Date | undefined;
}

export interface ViewsFollow {
  /** The followed `views`' key, to keep for the next read. */
  key: string;
  /** The range to show, from `anchor`. */
  range?: { view: View; anchor: Date };
  groupBy?: string;
  /** The strip's mode now. */
  utilization?: UtilizationMode;
  /** The mode the toolbar's toggle turns on. */
  utilizationOn?: 'percent' | 'left';
}

/** What to change for `views`; null when they're the ones followed already. */
export function followViews(views: WorkspaceViews, state: ViewsState): ViewsFollow | null {
  const key = JSON.stringify([views.range, views.group_by, views.utilization]);
  if (key === state.followed) return null;
  const followed: ViewsFollow = { key };
  if (views.utilization === 'percent' || views.utilization === 'left') followed.utilizationOn = views.utilization;
  if (!state.picked.utilization) followed.utilization = views.utilization ?? 'off';
  const range = VIEWS.find((view) => view === views.range);
  const anchor = state.followed === undefined ? state.date : state.anchor;
  if (!state.picked.view && range && range !== state.view && anchor) followed.range = { view: range, anchor };
  const groupBy = views.group_by?.trim();
  if (!state.picked.groupBy && groupBy && groupBy !== state.groupBy) followed.groupBy = groupBy;
  return followed;
}
