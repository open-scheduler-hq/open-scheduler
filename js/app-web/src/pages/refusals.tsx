/**
 * What a timeline, a calendar, a list or the balances couldn't do, said by the page around them, once, in the element's
 * place. A refused change stands until one is saved, a read that failed until one works (`os-loaded`), and each goes
 * with the view it was of. Refused again for the same reason, the sentence comes anew: it's seen to come, and a screen
 * reader says it again. A read that fails again says nothing new: nobody asked for it, it may be the element's own.
 */
import Box from '@mui/material/Box';
import type { Problem } from '@open-scheduler/core';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useClients } from '../session/session';
import { Notice } from '../ui/notice';

type Told = CustomEvent<{ problem: Problem; message: string }>;

/** A sentence, and how many were said before it: what tells it from the same one said again. */
interface Said {
  text: string;
  before: number;
}

export function useRefusals() {
  const { connection } = useClients();
  const [refused, setRefused] = useState<Said | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const count = useRef(0);
  /** Says why a change was refused, by the page itself or an element; null: the last one no longer matters. */
  const say = useCallback((text: string | null) => {
    setRefused(text === null ? null : { text, before: count.current });
    count.current += 1;
  }, []);
  /** Another view shows: what the one before couldn't do is over. */
  const clear = useCallback(() => {
    say(null);
    setUnread(null);
  }, [say]);
  /** What the element tells, for its props of these names. */
  const heard = useMemo(() => {
    const hear = (then: (message: string) => void) => async (event: Told) => {
      event.preventDefault(); // the page says it: the element needn't too
      const { problem, message } = event.detail;
      // The session's end, and the like, are the app's.
      if ((await connection.answered(problem.status, problem)) !== 'handled') then(message);
    };
    return { onBookingRejected: hear(say), onError: hear(setUnread), onLoaded: () => setUnread(null) };
  }, [connection, say]);
  return { refused, unread, say, clear, heard };
}

export type Refusals = ReturnType<typeof useRefusals>;

/** What `of` have to say, each sentence once; nothing when there is none. */
export function Refused(props: { of: readonly Refusals[] }) {
  const refused = props.of.flatMap((one) => one.refused ?? []);
  const unread = props.of
    .flatMap((one) => one.unread ?? [])
    .filter((text) => !refused.some((one) => one.text === text));
  if (refused.length + unread.length === 0) return null;
  return (
    <Box sx={{ display: 'grid', gap: 1, '@keyframes refused': { from: { opacity: 0 } } }}>
      {refused.map(({ text, before }) => (
        <Box key={`${before} ${text}`} sx={{ animation: 'refused 0.5s' }}>
          <Notice kind="error">{text}</Notice>
        </Box>
      ))}
      {[...new Set(unread)].map((text) => (
        <Notice key={text} kind="error">
          {text}
        </Notice>
      ))}
    </Box>
  );
}
