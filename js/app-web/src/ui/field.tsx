/** A labelled field whose refusal is tied to it (`aria-invalid`, `aria-describedby`), inside a `Form`. */
import { type InputHTMLAttributes, type SelectHTMLAttributes, useId } from 'react';
import { useFormState } from './form';

export function Field(
  props: {
    name: string;
    label: string;
    hint?: string;
  } & Omit<InputHTMLAttributes<HTMLInputElement>, 'name' | 'id'>,
) {
  const { name, label, hint, ...input } = props;
  const { errors } = useFormState();
  const id = useId();
  const error = errors[name];
  const described = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(' ');
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      )}
      <input
        {...input}
        id={id}
        name={name}
        aria-invalid={error ? true : undefined}
        aria-describedby={described || undefined}
      />
      {error && (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}

/** A labelled list of choices, as `Field` is for text. */
export function SelectField(
  props: {
    name: string;
    label: string;
    hint?: string;
    options: readonly { value: string; label: string }[];
  } & Omit<SelectHTMLAttributes<HTMLSelectElement>, 'name' | 'id'>,
) {
  const { name, label, hint, options, ...select } = props;
  const { errors } = useFormState();
  const id = useId();
  const error = errors[name];
  const described = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(' ');
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      )}
      <select
        {...select}
        id={id}
        name={name}
        aria-invalid={error ? true : undefined}
        aria-describedby={described || undefined}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {error && (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}
