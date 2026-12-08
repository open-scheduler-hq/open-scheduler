/** A labelled field whose refusal is tied to it (`aria-invalid`, `aria-describedby`), inside a `Form`. */
import {
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  useId,
} from 'react';
import { useFormState } from './form';

export function Field(
  props: {
    name: string;
    label: string;
    hint?: string;
    ref?: Ref<HTMLInputElement>;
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
    /** The choices; those with a `group` are shown under it, after the ones without, groups in first-seen order. */
    options: readonly { value: string; label: string; group?: string }[];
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
        {options
          .filter((option) => option.group === undefined)
          .map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        {[...new Set(options.flatMap((option) => (option.group === undefined ? [] : [option.group])))].map((group) => (
          <optgroup key={group} label={group}>
            {options
              .filter((option) => option.group === group)
              .map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
          </optgroup>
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

/** A labelled text area, as `Field` is for a line (one value per line: domains, scopes). */
export function TextAreaField(
  props: {
    name: string;
    label: string;
    hint?: string;
  } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'name' | 'id'>,
) {
  const { name, label, hint, ...area } = props;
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
      <textarea
        {...area}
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

/**
 * A group of controls that is one field of a `Form` (`name`: what a refusal names, `data-field`): a fieldset with its
 * legend, a hint, and the field's error tied to it; a refusal makes it focusable and invalid, so the form's focus
 * lands on it (part G plan, decision 15).
 */
export function FieldGroup(props: {
  name: string;
  legend: string;
  hint?: string;
  /** An error of the page's own, shown as a refusal's is. */
  error?: string;
  className?: string;
  children: ReactNode;
}) {
  const { errors } = useFormState();
  const id = useId();
  const error = props.error ?? errors[props.name];
  const described = [props.hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(' ');
  return (
    <fieldset
      className={props.className ? `field field-group ${props.className}` : 'field field-group'}
      data-field={props.name}
      aria-invalid={error ? true : undefined}
      aria-describedby={described || undefined}
      tabIndex={error ? -1 : undefined}
    >
      <legend>{props.legend}</legend>
      {props.hint && (
        <p id={`${id}-hint`} className="field-hint">
          {props.hint}
        </p>
      )}
      {props.children}
      {error && (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** A labelled checkbox of a `Form` (sent as `on` when checked), with a hint and its error. */
export function CheckboxField(props: {
  name: string;
  label: string;
  hint?: string;
  defaultChecked?: boolean;
  disabled?: boolean;
  onChange?(checked: boolean): void;
}) {
  const { errors } = useFormState();
  const id = useId();
  const error = errors[props.name];
  const described = [props.hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(' ');
  return (
    <div className="field checkbox-field">
      <label>
        <input
          type="checkbox"
          name={props.name}
          defaultChecked={props.defaultChecked}
          disabled={props.disabled}
          onChange={props.onChange ? (event) => props.onChange?.(event.currentTarget.checked) : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={described || undefined}
        />{' '}
        {props.label}
      </label>
      {props.hint && (
        <p id={`${id}-hint`} className="field-hint">
          {props.hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}
