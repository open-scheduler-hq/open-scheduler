/**
 * Each person's last view per workspace (M8 spec §8.4; part G plan, decision 18), in the browser's storage under
 * `os.view.<user>.<workspace>`: a view's name, not a secret. A view the workspace no longer offers is ignored, and so
 * is a storage that throws (private modes, a full quota).
 */
import type { WorkspaceView } from './workspace-url';

type ViewStorage = Pick<Storage, 'getItem' | 'setItem'>;

const key = (user: string, workspace: string) => `os.view.${user}.${workspace}`;

/** The page's storage, or null where reading it throws. */
export function browserStorage(): ViewStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readRememberedView(
  storage: ViewStorage | null,
  user: string,
  workspace: string,
  offered: readonly WorkspaceView[],
): WorkspaceView | null {
  try {
    const stored = storage?.getItem(key(user, workspace)) ?? null;
    return offered.find((view) => view === stored) ?? null;
  } catch {
    return null;
  }
}

export function rememberView(storage: ViewStorage | null, user: string, workspace: string, view: WorkspaceView): void {
  try {
    storage?.setItem(key(user, workspace), view);
  } catch {
    // Not remembered: the next visit opens the workspace's own view.
  }
}
