/**
 * A message on a page: a problem, a warning, that something worked, or something to know. A problem interrupts what a
 * screen reader says (`role="alert"`); the others are only text unless the page gives them a role (`status`: a change
 * that is read out when there is a pause). The role is the text's alone, so a button beside it isn't read out with it.
 */
import Alert from '@mui/material/Alert';
import type { ReactNode, Ref } from 'react';

export function Notice(props: {
  kind: 'info' | 'success' | 'warning' | 'error';
  role?: 'alert' | 'status';
  /** At its right: "Try again", "Undo". */
  action?: ReactNode;
  className?: string;
  /** The text's element, to move the focus to (with `tabIndex={-1}`). */
  ref?: Ref<HTMLDivElement>;
  tabIndex?: number;
  children: ReactNode;
}) {
  return (
    <Alert
      severity={props.kind}
      // MUI's Alert is an alert whatever it says.
      role="none"
      action={props.action}
      className={props.className}
      sx={{
        // The action goes under the text where both have no room: "Noch einmal versuchen" on a small phone.
        flexWrap: 'wrap',
        '& .MuiAlert-message': { flex: '1 1 min(12rem, 100% - 3rem)', minWidth: 0, overflowWrap: 'anywhere' },
        '& p': { margin: 0 },
      }}
    >
      <div
        ref={props.ref}
        role={props.role ?? (props.kind === 'error' ? 'alert' : undefined)}
        tabIndex={props.tabIndex}
      >
        {props.children}
      </div>
    </Alert>
  );
}
