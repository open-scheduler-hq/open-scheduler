/**
 * Adding oneself to People: the form for a new person (`/o/<id>/people/new?me=1`), filled in with what the session knows.
 * The address says only that it's about the reader; the page they came from is in the router's state.
 */
import type { Location } from 'react-router';

interface From {
  readonly from?: string;
}

/** The link to the form, from the page `here`, where it leads back to. */
export function addYourself(organization: string, here: Location): { to: string; state: From } {
  return {
    to: `/o/${encodeURIComponent(organization)}/people/new?me=1`,
    state: { from: `${here.pathname}${here.search}` },
  };
}

/** The page the form was opened from, or null (a reload keeps it, a link sent to someone doesn't have it). */
export function cameFrom(state: unknown): string | null {
  const from = (state as From | null)?.from;
  return typeof from === 'string' ? from : null;
}
