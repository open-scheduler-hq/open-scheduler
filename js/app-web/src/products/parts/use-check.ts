/**
 * What the rules say of the booking a form holds, a new one or a change, as the form changes (M10 spec §5.3): the
 * server's dry run, asked once the form rests. Only the answer about what the form shows now counts: an older one that
 * comes late is dropped, and an incomplete form has none.
 */
import type { BookingPatch, Problem, Schemas } from '@open-scheduler/core';
import { useEffect, useState } from 'react';
import { problemOf, unwrap } from '../../api/problems';
import { useClients } from '../../session/session';

export type BookingIn = Schemas['BookingIn'];
export type BookingWrite = Schemas['BookingWrite'];

const REST_MS = 400;

export interface Check {
  checking: boolean;
  answer: BookingWrite | null;
  problem: Problem | null;
}

const NOTHING: Check = { checking: false, answer: null, problem: null };

/** What a checked body (as JSON) books, and for whom; a change says it only when it changes that. */
function whom(body: string): string {
  if (body === '') return '';
  const { resources, booked_for } = JSON.parse(body) as Partial<BookingIn>;
  return JSON.stringify([resources?.map((one) => one.resource_id), booked_for ?? null]);
}

/**
 * `body` null: nothing to check. `of`: the booking that `body` changes, whose own time and use don't count against it;
 * left out, `body` is a new one.
 */
export function useCheck(body: BookingIn | BookingPatch | null, of?: string): Check {
  const { library } = useClients();
  const [found, setFound] = useState<{ of: string } & Check>({ of: '', ...NOTHING });
  const asked = body === null ? null : JSON.stringify(body);
  useEffect(() => {
    if (asked === null) {
      setFound({ of: '', ...NOTHING });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      const query = { dry_run: true };
      unwrap(
        of === undefined
          ? library.POST('/v1/bookings', { params: { query }, body: JSON.parse(asked) as BookingIn, signal })
          : library.PATCH('/v1/bookings/{booking_id}', {
              params: { path: { booking_id: of }, query },
              body: JSON.parse(asked) as BookingPatch,
              signal,
            }),
      ).then(
        (answer) => {
          if (!signal.aborted) setFound({ of: asked, checking: false, answer, problem: null });
        },
        (error: unknown) => {
          if (signal.aborted) return;
          const problem = problemOf(error);
          if (!problem.handled) setFound({ of: asked, checking: false, answer: null, problem: problem.problem });
        },
      );
    }, REST_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [library, asked, of]);
  if (asked === null) return NOTHING;
  if (found.of === asked) return found;
  // Until the newest answer is there, the last one stays, marked as being checked: the lines don't jump. One about
  // somebody (or something) else goes: under a new name it would read as theirs.
  return whom(found.of) === whom(asked) ? { ...found, checking: true } : { ...NOTHING, checking: true };
}
