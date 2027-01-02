/**
 * An answer that comes once a form is done: without a connection its change is kept, and the dialog stays open or is
 * closed meanwhile (M12 spec §5.1). Still open, it takes the answer as that to a sending of its own. So a refusal stands
 * where every other does, and what was typed is unsaved again.
 */
import { type RefObject, useEffect, useRef } from 'react';
import { useFormState } from '../../ui/form';
import { useDialogAsks } from '../../ui/form-dialog';

/** What the form's `onSubmit` gives for the answer, or throws. */
export type Late = () => unknown;

/** Whether the dialog that asks is still open, for an answer that may come once it isn't. */
export function useOpen(): RefObject<boolean> {
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  return open;
}

/**
 * In a form whose `onSubmit` gives `late()` while there is one: that is sent at once, or once the reader has answered
 * the question that stands then ("Discard your changes?") and stays.
 */
export function TakeLate({ late }: { late: Late | null }) {
  const { edited } = useFormState();
  const asks = useDialogAsks();
  const here = useRef<HTMLSpanElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each answer, which is gone when it was taken.
  useEffect(() => {
    if (!late || asks) return;
    edited();
    here.current?.closest('form')?.requestSubmit();
  }, [late, asks]);
  return <span ref={here} hidden />;
}
