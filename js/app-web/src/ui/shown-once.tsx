/**
 * Something shown only once (a token, an invitation or reset link; part G plan, Task 1): read-only, selected on
 * focus, with "Copy"; when the clipboard refuses, the text is selected for the keyboard. It lives only in the
 * component's state: never in storage, the history's state or the address.
 */
import { useId, useRef, useState } from 'react';
import { useI18n } from '../i18n/provider';

export function ShownOnce(props: { label: string; value: string; note: string }) {
  const { t } = useI18n();
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const [status, setStatus] = useState<string | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.value);
      setStatus(t('app.shownOnce.copied'));
    } catch {
      field.current?.focus();
      field.current?.select();
      setStatus(t('app.shownOnce.copyFailed'));
    }
  };
  return (
    <div className="notice made-secret">
      <p>{props.note}</p>
      <div className="field">
        <label htmlFor={id}>{props.label}</label>
        <input id={id} ref={field} readOnly value={props.value} onFocus={(event) => event.currentTarget.select()} />
      </div>
      <p>
        <button type="button" className="button" onClick={() => void copy()}>
          {t('app.shownOnce.copy')}
        </button>{' '}
        <span role="status">{status}</span>
      </p>
    </div>
  );
}
