/**
 * "New …": the button that adds to a list, and where it stands, the same for every list (M11 spec §1.1). Beside the
 * title once the list is read and holds something, and while it is searched; under "There are none yet" while it is
 * empty; and nowhere before that, also when the list can't be read: what refused the list (no connection, a role
 * that's gone) would refuse the new entry too, so "Try again" is the one thing to do. A list that was read stays, and
 * so does its button, when reading it again is refused. So it never moves away from under a press.
 */
import AddOutlined from '@mui/icons-material/AddOutlined';
import Button from '@mui/material/Button';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';

/** `to`, with its `state`: a page, or a dialog's address, `{...dialog.link('new')}` (routing/dialog-address.ts). */
export function AddButton(
  props: { children: ReactNode; to: string; state?: unknown } | { children: ReactNode; onClick(): void },
) {
  return (
    <Button
      variant="contained"
      color="primary"
      startIcon={<AddOutlined />}
      {...('to' in props ? { component: Link, to: props.to, state: props.state } : { onClick: props.onClick })}
    >
      {props.children}
    </Button>
  );
}

/**
 * Whether a list's button stands beside its title: once it holds anything, and also while it is read again. A list
 * read `filtered` has it there too, whatever was found: what a filter leaves out may be there all the same, and "none
 * found" has no button.
 */
export function useHolds(rows: readonly unknown[] | undefined, filtered = false): boolean {
  const [held, setHeld] = useState(false);
  const holds = rows === undefined ? held : filtered || rows.length > 0;
  if (holds !== held) setHeld(holds);
  return holds;
}
