/** What the browser is pointed at with (M11 spec): a mouse, or a finger, which gets the system's own controls. */
import useMediaQuery from '@mui/material/useMediaQuery';

/** Whether the main pointer is a finger, known in the first drawing, and followed as it changes. */
export function useTouch(): boolean {
  return useMediaQuery('(pointer: coarse)', { noSsr: true });
}

let pressing = false;

if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', () => (pressing = true), true);
  for (const end of ['pointerup', 'pointercancel']) document.addEventListener(end, () => (pressing = false), true);
}

/**
 * Runs `act` now, or once the press going on is over and its click done. What a field says when it's left moves the
 * page: a button that moves between the press and its end gets no click.
 */
export function afterPress(act: () => void): void {
  if (!pressing) {
    act();
    return;
  }
  const end = () => {
    document.removeEventListener('pointerup', end, true);
    document.removeEventListener('pointercancel', end, true);
    setTimeout(act);
  };
  document.addEventListener('pointerup', end, true);
  document.addEventListener('pointercancel', end, true);
}
