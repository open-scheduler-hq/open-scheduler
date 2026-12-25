/**
 * Each person's last view per workspace (M8 spec §8.4), in the browser's storage under `os.<page>.<user>.<workspace>`
 * (the workspace's own page is `view`): a view's name, not a secret. A view the page no longer offers is ignored, and
 * so is a storage that throws (private modes, a full quota).
 */
import type { WorkspaceView } from './workspace-url';

type ViewStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** Whose choice it is, and where: each page of a workspace keeps its own. */
export interface RememberedFor {
  page: string;
  user: string;
  workspace: string;
}

const key = (place: RememberedFor) => `os.${place.page}.${place.user}.${place.workspace}`;

/** The page's storage, or null where reading it throws. */
export function browserStorage(): ViewStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readRemembered<View extends string>(
  storage: ViewStorage | null,
  place: RememberedFor,
  offered: readonly View[],
): View | null {
  try {
    const stored = storage?.getItem(key(place)) ?? null;
    return offered.find((view) => view === stored) ?? null;
  } catch {
    return null;
  }
}

export function remember(storage: ViewStorage | null, place: RememberedFor, view: string): void {
  try {
    storage?.setItem(key(place), view);
  } catch {
    // Not remembered: the next visit opens the page's own view.
  }
}

export function readRememberedView(
  storage: ViewStorage | null,
  user: string,
  workspace: string,
  offered: readonly WorkspaceView[],
): WorkspaceView | null {
  return readRemembered(storage, { page: 'view', user, workspace }, offered);
}

export function rememberView(storage: ViewStorage | null, user: string, workspace: string, view: WorkspaceView): void {
  remember(storage, { page: 'view', user, workspace }, view);
}
