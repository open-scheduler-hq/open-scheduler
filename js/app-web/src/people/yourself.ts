/**
 * Adding oneself to People: the dialog for a new person (`/o/<id>/people/new?me=1`), filled in with what the session
 * knows. Closed, and once it is saved, it goes one step back, to the page it was opened from; an address opened by
 * itself closes to People (routing/dialog-address.ts).
 */
export function addYourself(organization: string): { to: string; state: { over: true } } {
  return { to: `/o/${encodeURIComponent(organization)}/people/new?me=1`, state: { over: true } };
}
