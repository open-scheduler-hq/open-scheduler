/**
 * What the rules say of the booking a form holds, a new one, a change or a series, as the form changes (M10 spec §5.3):
 * the server's dry run, asked once the form rests. Only the answer about what the form shows now counts: an older one
 * that comes late is dropped, and an incomplete form has none.
 */
import type { BookingPatch, Problem, Schemas, SeriesInput, SeriesWrite } from '@open-scheduler/core';
import { useCallback, useEffect, useState } from 'react';
import { problemOf, unwrap } from '../../api/problems';
import { useClients } from '../../session/session';

export type BookingIn = Schemas['BookingIn'];
export type BookingWrite = Schemas['BookingWrite'];

const REST_MS = 400;

export interface DryRun<Answer> {
  checking: boolean;
  answer: Answer | null;
  problem: Problem | null;
}
export type Check = DryRun<BookingWrite>;

/** `body` without its note, which changes nothing about what is free: while one is typed, nothing is asked anew. */
export function withoutNote<Body extends BookingIn | BookingPatch>(body: Body): Omit<Body, 'description'> {
  const { description, ...asked } = body;
  return asked;
}

const NOTHING = { checking: false, answer: null, problem: null };

/** What a checked body (as JSON) books, and for whom; a change says it only when it changes that. */
function whom(body: string): string {
  if (body === '') return '';
  const { resources, booked_for } = JSON.parse(body) as Partial<BookingIn>;
  return JSON.stringify([resources?.map((one) => one.resource_id), booked_for ?? null]);
}

/** Asks `ask` about `body` once it rests, and anew with another `round`; `body` null: nothing to ask. */
function useDryRun<Body, Answer>(
  body: Body | null,
  ask: (body: Body, signal: AbortSignal) => Promise<Answer>,
  round = 0,
): DryRun<Answer> {
  const [found, setFound] = useState<{ of: string; round: number } & DryRun<Answer>>({ of: '', round, ...NOTHING });
  const asked = body === null ? null : JSON.stringify(body);
  useEffect(() => {
    if (asked === null) {
      setFound({ of: '', round: 0, ...NOTHING });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      ask(JSON.parse(asked) as Body, signal).then(
        (answer) => {
          if (!signal.aborted) setFound({ of: asked, round, checking: false, answer, problem: null });
        },
        (error: unknown) => {
          if (signal.aborted) return;
          const problem = problemOf(error);
          if (!problem.handled) setFound({ of: asked, round, checking: false, answer: null, problem: problem.problem });
        },
      );
    }, REST_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [ask, asked, round]);
  if (asked === null) return NOTHING;
  if (found.of === asked && found.round === round) return found;
  // Until the newest answer is there, the last one stays, marked as being checked: the lines don't jump. One about
  // somebody (or something) else goes: under a new name it would read as theirs.
  return whom(found.of) === whom(asked) ? { ...found, checking: true } : { ...NOTHING, checking: true };
}

/**
 * `body` null: nothing to check. `of`: the booking that `body` changes, whose own time and use don't count against it;
 * left out, `body` is a new one.
 */
export function useCheck(body: BookingIn | BookingPatch | null, of?: string): Check {
  const { library } = useClients();
  const ask = useCallback(
    (asked: BookingIn | BookingPatch, signal: AbortSignal) => {
      const query = { dry_run: true };
      return unwrap(
        of === undefined
          ? library.POST('/v1/bookings', { params: { query }, body: asked as BookingIn, signal })
          : library.PATCH('/v1/bookings/{booking_id}', {
              params: { path: { booking_id: of }, query },
              body: asked as BookingPatch,
              signal,
            }),
      );
    },
    [library, of],
  );
  return useDryRun(body, ask);
}

/** The same of a booking that repeats: all its times at once. Another `round` asks again about the same. */
export function useSeriesCheck(body: SeriesInput | null, round: number): DryRun<SeriesWrite> {
  const { library } = useClients();
  const ask = useCallback(
    (asked: SeriesInput, signal: AbortSignal) =>
      unwrap(library.POST('/v1/series', { params: { query: { dry_run: true } }, body: asked, signal })),
    [library],
  );
  return useDryRun(body, ask, round);
}
