/**
 * Safari scrolls to a text field that takes the focus without regard for its scroll margin (`frame.tsx`): a refused
 * field, or one reached with Tab, would stand behind the header or the phone's bar. This moves the page by what is
 * missing; where a browser kept the margin, nothing is.
 *
 * It does the same for whatever a key moves the focus to: Firefox forgets the margin for what stands in a line that
 * scrolls itself, as the administration's sections do, and Bryntum scrolls a plan's rows alone, not the page.
 *
 * In a dialog it is the dialog's fields that scroll. There Safari brings only the cursor's line into view, so a field of
 * several lines reached with Tab would end under the buttons.
 */
import { useEffect } from 'react';

const FIELD = 'input, textarea, select, [contenteditable="true"]';
/** What scrolls in a dialog (`ui/dialog.tsx`). */
const DIALOG = '.dialog-body';
const PLAN = 'os-timeline, os-calendar, os-list';

/** What has the focus: in a plan, the part inside it. */
function focused(): Element | null {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

/** How far `part` keeps from the window's edges: nothing for the bars themselves, and for a dialog. */
function marginOf(part: Element): { top: number; bottom: number } {
  const { scrollMarginTop, scrollMarginBottom } = getComputedStyle(part);
  return { top: Number.parseFloat(scrollMarginTop) || 0, bottom: Number.parseFloat(scrollMarginBottom) || 0 };
}

/** Scrolls a dialog's fields until `field` stands clear of its title and its buttons, by the padding they keep. */
function clearIn(body: Element, field: HTMLElement): void {
  const room = body.getBoundingClientRect();
  const { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(body);
  const { top, bottom } = field.getBoundingClientRect();
  const above = top - room.top - (Number.parseFloat(scrollPaddingTop) || 0);
  const below = bottom - room.bottom + (Number.parseFloat(scrollPaddingBottom) || 0);
  // A field higher than the room shows its beginning.
  if (above < 0) body.scrollTop += above;
  else if (below > 0) body.scrollTop += Math.min(above, below);
}

/** Moves the page until `part` stands clear of the bars, by the margins of `field`: itself, or the plan it is in. */
function clear(field: HTMLElement, part: Element): void {
  const margin = marginOf(field);
  const { top, bottom } = part.getBoundingClientRect();
  const above = top - margin.top;
  const below = bottom + margin.bottom - window.innerHeight;
  // A field higher than the room between the bars shows its beginning.
  if (above < 0) window.scrollBy(0, above);
  else if (below > 0) window.scrollBy(0, Math.min(above, below));
}

export function useClearFields(): void {
  useEffect(() => {
    let pressed = false;
    /** The person used a key last, not the mouse or a finger. */
    let keyed = false;
    let frame = 0;
    /** What had the focus when the person went to another tab or window. */
    let left: Element | null = null;
    /** What had the focus before the key held now, or the last one, was pressed. */
    let before: Element | null = null;
    const press = () => {
      pressed = true;
      keyed = false;
      left = null; // Safari may say nothing of the return: a field asked for from here on is a new one
    };
    const release = () => {
      pressed = false;
    };
    const key = ({ repeat }: KeyboardEvent) => {
      keyed = true;
      if (!repeat) before = focused();
    };
    const leave = () => {
      left = document.activeElement;
    };
    const soon = (field: HTMLElement) => {
      cancelAnimationFrame(frame);
      // The browser's own scrolling comes first, with the next frame.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          if (document.activeElement !== field) return;
          const body = field.closest(DIALOG);
          if (body) clearIn(body, field);
          else clear(field, focused() ?? field);
        });
      });
    };
    const focus = ({ target }: FocusEvent) => {
      // Back again, the browser tells the field that kept the focus once more: the page stays where it was scrolled to.
      const back = target === left;
      left = null;
      // Under a mouse button held down the page stays: the press would end beside the field.
      if (back || pressed || !(target instanceof HTMLElement)) return;
      const asked = target.closest(DIALOG) ? keyed : target.closest('main');
      if (target.matches(FIELD) ? asked : keyed && marginOf(target).top > 0) soon(target);
    };
    // Which part of a plan has the focus is the plan's own matter, and no event says it out here: the key let go does.
    // Only a key that moved it: a booking that was clicked, and scrolled away from, stays where it is.
    const moved = ({ target }: KeyboardEvent) => {
      const part = focused();
      if (part === before || !(target instanceof HTMLElement) || !target.matches(PLAN)) return;
      before = part;
      if (target.closest('main')) soon(target);
    };
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    window.addEventListener('blur', leave);
    window.addEventListener('keydown', key, true);
    window.addEventListener('keyup', moved, true);
    document.addEventListener('focusin', focus);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      window.removeEventListener('blur', leave);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('keyup', moved, true);
      document.removeEventListener('focusin', focus);
    };
  }, []);
}
