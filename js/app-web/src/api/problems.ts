/** Problems as a page shows them (spec §5.6): a form's fields each get their own text, the rest one summary. */
import { isProblem, networkProblem, type Problem, problemFromResponse, type Translator } from '@open-scheduler/core';
import { isHandled } from './clients';

/** A refused answer, thrown by `unwrap`; `handled`: the connection acted on it, so the page shows nothing. */
export class ApiProblem extends Error {
  readonly problem: Problem;
  readonly handled: boolean;

  constructor(problem: Problem, handled = false) {
    super(problem.detail || problem.code);
    this.name = 'ApiProblem';
    this.problem = problem;
    this.handled = handled;
  }
}

/** The problem in anything a read threw: an `ApiProblem`'s, else a network problem. */
export function problemOf(error: unknown): ApiProblem {
  if (error instanceof ApiProblem) return error;
  return new ApiProblem(networkProblem(error));
}

/** An `openapi-fetch` result's data, or an `ApiProblem` thrown. */
export async function unwrap<T>(call: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  let result: { data?: T; error?: unknown; response: Response };
  try {
    result = await call;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw problemOf(error);
  }
  const { data, error, response } = result;
  if (!response.ok) {
    const problem = isProblem(error) ? { ...error, params: error.params ?? {} } : problemFromResponse(response, error);
    throw new ApiProblem(problem, isHandled(response));
  }
  return data as T;
}

/** Whether all that `item` says is that something is missing, not what: enough at its field, not away from it. */
function saysOnlyMissing(item: NonNullable<Problem['errors']>[number]): boolean {
  if (item.code === 'value.required') return true;
  const { reason, min_length } = item.params ?? {};
  if (item.code !== 'value.invalid') return false;
  return reason === 'missing' || ((reason === 'string_too_short' || reason === 'too_short') && min_length === 1);
}

/**
 * A problem's texts for a form: a 422's items about a field by its path, without the body's prefix, which the server
 * writes for its own checks but not for the schema's (`["body", "email"]` and `["email"]` → `email`,
 * `["body", "fields", "serial"]` → `fields.serial`, `["body", "auto_join_domains", 1]` → `auto_join_domains.1`);
 * everything else one summary (null when nothing is left); each on a line of its own. `Form` puts each at the field it
 * shows. `missing`: the fields whose only text is that they are missing.
 */
export function fieldErrors(
  problem: Problem,
  t: Pick<Translator, 't' | 'formatProblem'>,
): { fields: Record<string, string>; summary: string | null; missing: ReadonlySet<string> } {
  const missing = new Set<string>();
  if (!problem.errors?.length) return { fields: {}, summary: t.formatProblem(problem), missing };
  const fields: Record<string, string> = {};
  const rest: string[] = [];
  for (const item of problem.errors) {
    const text = t.t(item.code, item.params ?? {}, item.path);
    const field = item.path[0] === 'body' ? item.path.slice(1) : item.path;
    if (field.length > 0) {
      const name = field.join('.');
      if (!saysOnlyMissing(item)) missing.delete(name);
      else if (!(name in fields)) missing.add(name);
      fields[name] = fields[name] ? `${fields[name]}\n${text}` : text;
    } else {
      rest.push(text);
    }
  }
  return { fields, summary: rest.length ? rest.join('\n') : null, missing };
}
