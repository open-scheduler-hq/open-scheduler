/** Errors as RFC 9457 problems (spec §5.6), including the ones the client makes up itself. */
import type { Problem } from './types';

/** Thrown where a call can't return a result object (e.g. loading the timeline). */
export class ProblemError extends Error {
  readonly problem: Problem;

  constructor(problem: Problem) {
    super(problem.detail || problem.code);
    this.name = 'ProblemError';
    this.problem = problem;
  }
}

export function isProblem(value: unknown): value is Problem {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.status === 'number' && typeof candidate.code === 'string';
}

/** A problem made on the client, e.g. `booking.duplicate_resource` before a request is sent. */
export function localProblem(code: string, status = 422, params: Record<string, unknown> = {}): Problem {
  return { status, title: '', code, detail: code, params };
}

/** The problem in an error response; a body that isn't one (a proxy's HTML page) becomes `http.error`. */
export function problemFromResponse(response: Response, body: unknown): Problem {
  if (isProblem(body)) return { ...body, params: body.params ?? {} };
  return {
    status: response.status,
    title: response.statusText,
    code: 'http.error',
    detail: `HTTP ${response.status}`,
    params: { status: response.status },
  };
}

/** The request never got an answer: offline, DNS, CORS, … */
export function networkProblem(error: unknown): Problem {
  const detail = error instanceof Error ? error.message : String(error);
  return { status: 0, title: 'Network error', code: 'network.error', detail, params: {} };
}
