/**
 * Something shown only once (a token, an invitation or reset link; part G plan, Task 1): read-only, selected on
 * focus, with "Copy"; when the clipboard refuses, the text is selected for the keyboard. It takes the focus when it
 * appears and with each new value, so it scrolls into view and its label is read out wherever the page shows it
 * (review I2); a new value starts without "Copied." (M1). It lives only in the component's state: never in storage,
 * the history's state or the address.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n/provider';

export function ShownOnce(props: { label: string; value: string; note: string }) {
  return (
    <div className="notice made-secret">
      <p>{props.note}</p>
      <CopyField key={props.value} label={props.label} value={props.value} focus />
    </div>
  );
}

/** A read-only value with "Copy" (a redirect URI to give a provider, a link shown once); `focus`: it takes the focus. */
export function CopyField(props: { label: string; value: string; focus?: boolean }) {
  const { t } = useI18n();
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const [status, setStatus] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it appears (ShownOnce keys it by its value).
  useEffect(() => {
    if (props.focus) field.current?.focus();
  }, []);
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
    <>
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
    </>
  );
}
