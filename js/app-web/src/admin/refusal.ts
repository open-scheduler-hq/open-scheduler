/**
 * The admin screens' refusals (part G plan, Global Constraints): `forbidden` on giving or taking away is the server's
 * rule that an admin gives only what they hold (spec §6.4), so its text says so.
 */
import type { Problem, Translator } from '@open-scheduler/core';
import { useEffect } from 'react';
import { ApiProblem } from '../api/problems';
import { useAdminAccess } from './layout';

export const GIVE_ONLY_YOURS = 'app.admin.giveOnlyYours';

/** What a `Form` adds after a refusal, by code. */
export function adminNotes(t: Translator['t']): Readonly<Record<string, string>> {
  return { forbidden: t(GIVE_ONLY_YOURS) };
}

/** A refusal's text, with the sentence `forbidden` needs. */
export function refusalText(translator: Pick<Translator, 't' | 'formatProblem'>, problem: Problem): string {
  const text = translator.formatProblem(problem);
  return problem.code === 'forbidden' ? `${text} ${translator.t(GIVE_ONLY_YOURS)}` : text;
}

/** A section's read refused with `forbidden`: the person may have lost the role, so the layout asks again. */
export function useRereadOnForbidden(problem: Problem | null) {
  const { reread } = useAdminAccess();
  useEffect(() => {
    if (problem?.code === 'forbidden') reread();
  }, [problem, reread]);
}

/** A problem of a form's own (no request sent): each item's `code` (a text's key) shows at its `path`. */
export function formProblem(items: readonly { path: string[]; code: string }[]): ApiProblem {
  return new ApiProblem({
    status: 422,
    title: '',
    code: 'validation_failed',
    detail: '',
    params: {},
    errors: items.map((item) => ({ code: item.code, path: item.path, params: {} })),
  });
}
