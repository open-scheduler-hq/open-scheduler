/**
 * A list and the button that adds to it: over the list, or under "There are none yet" while there is nothing in it.
 * Both come once the list is read: a button that moved then would be missed by a press.
 */
import type { ReactNode } from 'react';
import { Empty } from '../ui/empty';
import { Lead } from './list';

export function AddTo(props: {
  /** Whether there is nothing in the list at all (not only nothing found). */
  none: boolean;
  /** What is said then. */
  nothing: string;
  /** The button; null while the form it opens is there. */
  start: ReactNode;
  children: ReactNode;
}) {
  if (props.none) return props.start ? <Empty title={props.nothing} action={props.start} /> : null;
  return (
    <>
      {props.start && <Lead>{props.start}</Lead>}
      {props.children}
    </>
  );
}
