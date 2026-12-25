/**
 * Safari scrolls to a text field that takes the focus without regard for its scroll margin (`frame.tsx`): a refused
 * field, or one reached with Tab, would stand behind the header or the phone's bar. This moves the page by what is
 * missing; where a browser kept the margin, nothing is.
 */
import { useEffect } from 'react';

const FIELD = 'input, textarea, select, [contenteditable="true"]';

function clear(field: HTMLElement): void {
  const margin = getComputedStyle(field);
  const { top, bottom } = field.getBoundingClientRect();
  const above = top - (Number.parseFloat(margin.scrollMarginTop) || 0);
  const below = bottom + (Number.parseFloat(margin.scrollMarginBottom) || 0) - window.innerHeight;
  // A field higher than the room between the bars shows its beginning.
  if (above < 0) window.scrollBy(0, above);
  else if (below > 0) window.scrollBy(0, Math.min(above, below));
}

export function useClearFields(): void {
  useEffect(() => {
    let pressed = false;
    let frame = 0;
    /** What had the focus when the person went to another tab or window. */
    let left: Element | null = null;
    const press = () => {
      pressed = true;
      left = null; // Safari may say nothing of the return: a field asked for from here on is a new one
    };
    const release = () => {
      pressed = false;
    };
    const leave = () => {
      left = document.activeElement;
    };
    const focus = ({ target }: FocusEvent) => {
      // Back again, the browser tells the field that kept the focus once more: the page stays where it was scrolled to.
      const back = target === left;
      left = null;
      // Under a mouse button held down the page stays: the press would end beside the field.
      if (back || pressed || !(target instanceof HTMLElement) || !target.matches(FIELD) || !target.closest('main'))
        return;
      cancelAnimationFrame(frame);
      // The browser's own scrolling comes first, with the next frame.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          if (document.activeElement === target) clear(target);
        });
      });
    };
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    window.addEventListener('blur', leave);
    document.addEventListener('focusin', focus);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      window.removeEventListener('blur', leave);
      document.removeEventListener('focusin', focus);
    };
  }, []);
}
