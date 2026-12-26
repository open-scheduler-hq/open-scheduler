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

/** Gives the focus back when it goes. A part of its own, after the dialog: what goes together goes in this order. */
function Back(props: { to: HTMLElement | null }) {
  const { to } = props;
  useEffect(() => () => to?.focus(), [to]);
  return null;
}

export function FromBar(props: { bar: HTMLElement | null; children: ReactNode }) {
  const begun = useRef(false);
  const press = (event: MouseEvent) => {
    // `detail` counts the clicks that follow each other: the first one in the dialog counts 1, from a keyboard 0.
    if (begun.current || event.detail < 2) {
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
