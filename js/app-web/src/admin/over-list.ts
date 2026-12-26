/** What the administration's forms over their lists share (ui/form-dialog.tsx): their title, and what they read first. */
import type { Translator } from '@open-scheduler/core';
import type { ApiState } from '../api/use-api';

/** "New …" where there is no `id`, "Edit <name>" once the name is known, and until then what the list is called. */
export function dialogTitle(
  t: Translator['t'],
  id: string | null,
  name: string | undefined,
  texts: { new: string; list: string },
): string {
  if (id === null) return t(texts.new);
  return name ? t('app.editNamed', { name }) : t(texts.list);
}

/**
 * Several reads as one, for a dialog that needs them all before its form can be shown (its `reading`). Once each was
 * read, the form stays, also while the list under it is read again.
 */
export function together(
  ...reads: readonly ApiState<unknown>[]
): Pick<ApiState<unknown>, 'loading' | 'problem' | 'reload'> {
  const missing = reads.filter((read) => read.data === undefined);
  const refused = missing.filter((read) => read.problem !== null);
  return {
    loading: refused.length === 0 && missing.length > 0,
    problem: refused[0]?.problem ?? null,
    reload: () => {
      for (const read of refused) read.reload();
    },
  };
}
