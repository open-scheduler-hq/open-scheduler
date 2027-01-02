/**
 * A button that asks once more in place before it acts ("Cancel booking" → "Yes, cancel it" / "Keep it"). When the
 * question goes, either way, the focus comes back to the button; a list whose row the action removes moves it on
 * itself. In the foot of a form's dialog (`FormDialog`'s `more`) the question takes the place of all its buttons.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/provider';

/** What a `ConfirmButton` asks. */
export interface Confirmation {
  question: string;
  yes: string;
  no: string;
  onConfirm(): void;
  /** Gives the focus back to the button, once it is seen again. */
  focus(): void;
}

/** Asks it in a place of its own, not where the button stands; gives back how to stop asking. */
export const AskElsewhere = createContext<((confirmation: Confirmation) => () => void) | null>(null);

export function ConfirmButton(props: {
  label: string;
  /** Its name, where the label alone doesn't say what it is about. */
  ariaLabel?: string;
  confirm: string;
  /** What the answer does, said beside the question (a tree entry's removal). */
  question?: string;
  /** The answer that changes nothing, where "Keep it" doesn't fit. */
  no?: string;
  disabled?: boolean;
  onConfirm(): void;
}) {
  const { t } = useI18n();
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const answered = useRef(false);
  const elsewhere = useContext(AskElsewhere);
  const withdraw = useRef<(() => void) | null>(null);
  // The answer can come after the button was drawn again: it acts on what is there by then.
  const latest = useRef(props.onConfirm);
  useEffect(() => {
    latest.current = props.onConfirm;
  });
  useEffect(() => () => withdraw.current?.(), []);

  useEffect(() => {
    if (asking || !answered.current) return;
    answered.current = false;
    button.current?.focus();
  }, [asking]);

  const answer = () => {
    answered.current = true;
    setAsking(false);
  };

  const no = props.no ?? t('app.keep');
  const ask = () => {
    if (!elsewhere) return setAsking(true);
    withdraw.current = elsewhere({
      question: props.question ?? props.label,
      yes: props.confirm,
      no,
      onConfirm: () => latest.current(),
      focus: () => button.current?.focus(),
    });
  };

  if (!asking) {
    return (
      <Button ref={button} aria-label={props.ariaLabel} disabled={props.disabled ?? false} onClick={ask}>
        {props.label}
      </Button>
    );
  }
  return (
    <Box component="span" sx={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
      {props.question && (
        <Typography component="span" variant="body2" sx={{ flexBasis: '100%', color: 'text.secondary' }}>
          {props.question}
        </Typography>
      )}
      <Button
        variant="contained"
        color="error"
        // The question replaces the button that had the focus.
        autoFocus
        onClick={() => {
          answer();
          props.onConfirm();
        }}
      >
        {props.confirm}
      </Button>
      <Button onClick={answer}>{no}</Button>
    </Box>
  );
}
