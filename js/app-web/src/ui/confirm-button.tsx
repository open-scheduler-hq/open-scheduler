/**
 * A button that asks once more in place before it acts ("Cancel booking" → "Yes, cancel it" / "Keep it"). When the
 * question goes, either way, the focus comes back to the button; a list whose row the
 * action removes moves it on itself.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/provider';

export function ConfirmButton(props: {
  label: string;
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

  useEffect(() => {
    if (asking || !answered.current) return;
    answered.current = false;
    button.current?.focus();
  }, [asking]);

  const answer = () => {
    answered.current = true;
    setAsking(false);
  };

  if (!asking) {
    return (
      <Button ref={button} disabled={props.disabled ?? false} onClick={() => setAsking(true)}>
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
      <Button onClick={answer}>{props.no ?? t('app.keep')}</Button>
    </Box>
  );
}
