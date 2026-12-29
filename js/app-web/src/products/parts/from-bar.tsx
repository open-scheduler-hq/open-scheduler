/**
 * Around a page's own dialog that a bar of a timeline or calendar opened (`os-open-booking`, `os-booking-click`):
 *
 * - It opens at the first click of a double click, so the second one lands in it: that one presses nothing.
 * - The focus goes back to the bar at the end. The bar is inside the element's shadow, where the dialog, which gives the
 *   focus back by itself, only sees the element.
 */
import Box from '@mui/material/Box';
import { type MouseEvent, type ReactNode, useEffect, useRef } from 'react';

/** The bar that has the focus in the element that sent `event`. */
export function barOf(event: Event): HTMLElement | null {
  const active = event.currentTarget instanceof Element ? event.currentTarget.shadowRoot?.activeElement : null;
  return active instanceof HTMLElement ? active : null;
}

/** Whether a press is the second of a double click: `detail` counts those that follow each other, a keyboard's as 0. */
const isSecond = (event: { detail: number }) => event.detail >= 2;

const PRESSES = ['mousedown', 'click', 'dblclick'] as const;

/**
 * The first of the two for a dialog that the page doesn't draw itself, a booking's details over the page. From the
 * click that opens them on, a double click's second one does nothing: neither in the dialog, nor on the bar, which
 * would open them once more.
 */
export function onlyFirstClick(): void {
  const press = (event: Event) => {
    if (isSecond(event as UIEvent)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    } else for (const kind of PRESSES) document.removeEventListener(kind, press, true);
  };
  // At once: the second click may be waiting already, before any timer. This one has passed the document.
  for (const kind of PRESSES) document.addEventListener(kind, press, true);
}

/** Gives the focus back when it goes. A part of its own, after the dialog: what goes together goes in this order. */
function Back(props: { to: HTMLElement | null }) {
  const { to } = props;
  useEffect(() => () => to?.focus(), [to]);
  return null;
}

export function FromBar(props: { bar: HTMLElement | null; children: ReactNode }) {
  const begun = useRef(false);
  const press = (event: MouseEvent) => {
    if (begun.current || !isSecond(event)) {
      begun.current = true;
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <Box sx={{ display: 'contents' }} onMouseDownCapture={press} onClickCapture={press}>
      {props.children}
      <Back to={props.bar} />
    </Box>
  );
}
