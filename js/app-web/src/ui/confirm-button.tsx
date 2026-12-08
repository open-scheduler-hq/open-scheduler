/** A button that asks once more in place before it acts ("Cancel booking" → "Yes, cancel it" / "Keep it"). */
import { useState } from 'react';
import { useI18n } from '../i18n/provider';

export function ConfirmButton(props: { label: string; confirm: string; disabled?: boolean; onConfirm(): void }) {
  const { t } = useI18n();
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className="button" disabled={props.disabled} onClick={() => setAsking(true)}>
        {props.label}
      </button>
    );
  }
  return (
    <span className="confirm-inline">
      <button
        type="button"
        className="button danger"
        // biome-ignore lint/a11y/noAutofocus: the question replaces the button that had the focus.
        autoFocus
        onClick={() => {
          setAsking(false);
          props.onConfirm();
        }}
      >
        {props.confirm}
      </button>
      <button type="button" className="button" onClick={() => setAsking(false)}>
        {t('app.keep')}
      </button>
    </span>
  );
}
