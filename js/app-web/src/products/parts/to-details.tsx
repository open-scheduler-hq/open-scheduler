/**
 * In the foot of the form that changes a booking, opened from a bar of a calendar or a timeline: leads to the booking's
 * details. They open over the same page, so the form goes, after its question when something was entered.
 */
import Button from '@mui/material/Button';
import type { MouseEvent, ReactNode } from 'react';
import { Link } from 'react-router';
import type { DialogAddress } from '../../routing/dialog-address';

export type ToDetails = ReturnType<DialogAddress['link']>;

export function ToDetails(props: { to: ToDetails; onLeave(): void; children: ReactNode }) {
  // Opened in a tab of its own, it leaves nothing.
  const pressed = (event: MouseEvent) => {
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) props.onLeave();
  };
  return (
    <Button variant="text" component={Link} {...props.to} onClick={pressed}>
      {props.children}
    </Button>
  );
}
