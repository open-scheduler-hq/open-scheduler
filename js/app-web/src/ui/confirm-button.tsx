/**
 * A button that asks once more in place before it acts ("Cancel booking" → "Yes, cancel it" / "Keep it"). When the
 * question goes, either way, the focus comes back to the button (part G plan, decision 13); a list whose row the
 * action removes moves it on itself.
 */
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/provider';

export function ConfirmButton(props: {
  label: string;
  confirm: string;
  /** What the answer does, said beside the question (a tree entry's removal). */
  question?: string;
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
      <button ref={button} type="button" className="button" disabled={props.disabled} onClick={() => setAsking(true)}>
        {props.label}
      </button>
    );
  }
  return (
    <span className="confirm-inline">
      {props.question && <span className="confirm-question">{props.question}</span>}
      <button
        type="button"
        className="button danger"
        // biome-ignore lint/a11y/noAutofocus: the question replaces the button that had the focus.
        autoFocus
        onClick={() => {
          answer();
          props.onConfirm();
        }}
      >
        {props.confirm}
      </button>
      <button type="button" className="button" onClick={answer}>
        {t('app.keep')}
      </button>
    </span>
  );
}
