import { useRef, useState } from 'react';

/**
 * What `read` holds as it is stored: the server's answer to this section's save, until it is read again. The form
 * shows what the server answered as soon as it says "Saved.", and a save right after it compares with that. `store`
 * takes what is stored now to what it is with the answer: another save's answer may have come while this one was sent.
 */
export function useStored<T>(read: T): [T, (change: (stored: T) => T) => void] {
  const [answer, setAnswer] = useState<{ to: T; stored: T } | null>(null);
  // A read begun before a save can end while it is sent: the save's answer is the newer one all the same.
  const latest = useRef(read);
  latest.current = read;
  const store = (change: (stored: T) => T) => {
    const to = latest.current;
    setAnswer((before) => ({ to, stored: change(before && before.to === to ? before.stored : to) }));
  };
  return [answer && answer.to === read ? answer.stored : read, store];
}
