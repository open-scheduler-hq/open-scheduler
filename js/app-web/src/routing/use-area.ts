/**
 * A part of the app (area.ts) for who needs it now: asked for when it isn't here, and again on `retry`.
 *
 * A script can fail to come: without a connection, or in a tab left open while the server was updated, whose old files
 * are gone. Then `failed` says so, for "Try again" to be offered. That asks for the script again; where only the script
 * is missing and the server answers, it loads the app anew, since nothing else brings the new version's files (and since
 * a browser may remember that a script failed). Never by itself: a file missing for good would reload the page without
 * end.
 */
import { useCallback, useEffect, useState } from 'react';
import { unwrap } from '../api/problems';
import { useClients } from '../session/session';
import type { Area } from './area';

interface Asking<Part> {
  /** For which part: with another one, all starts over. */
  area: Area<Part>;
  failed: boolean;
  /** Whether "Try again" was pressed: only then may the app be loaded anew. */
  again: boolean;
}

export function useArea<Part extends object>(area: Area<Part>): { here: Part | null; failed: boolean; retry(): void } {
  const { app } = useClients();
  const [asking, setAsking] = useState<Asking<Part>>({ area, failed: false, again: false });
  const now = asking.area === area ? asking : { area, failed: false, again: false };
  const here = area.here();
  const { failed, again } = now;
  const waits = here === null && !failed;
  useEffect(() => {
    if (!waits) return;
    let open = true;
    const wait = async () => {
      try {
        await area.bring();
        if (open) setAsking({ area, failed: false, again: false });
        return;
      } catch {
        // Said by who needs the part, or put right by loading the app anew.
      }
      const updated = open && again && (await answers(app));
      // Gone on to another page by then: that one stays as it is.
      if (!open) return;
      if (updated) window.location.reload();
      else setAsking({ area, failed: true, again });
    };
    void wait();
    return () => {
      open = false;
    };
  }, [area, waits, again, app]);
  const retry = useCallback(() => setAsking({ area, failed: false, again: true }), [area]);
  return { here, failed, retry };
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
