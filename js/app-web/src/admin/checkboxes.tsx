/**
 * A group of checkboxes that is one field of a `Form` (part G plan, Task 1): its checked values are sent under
 * `name`; a disabled option (a synced group) shows as it is and is neither changeable nor sent.
 */
import { FieldGroup } from '../ui/field';

export interface CheckboxOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** Shown after the label (where a disabled option comes from). */
  hint?: string;
}

export function Checkboxes(props: {
  name: string;
  legend: string;
  options: readonly CheckboxOption[];
  defaultValues: readonly string[];
  hint?: string;
  /** Shown instead of the boxes when there are none. */
  empty?: string;
  error?: string;
}) {
  return (
    <FieldGroup name={props.name} legend={props.legend} hint={props.hint} error={props.error} className="checkboxes">
      {props.options.length === 0 && props.empty ? <p className="field-hint">{props.empty}</p> : null}
      {props.options.map((option) => (
        <label key={option.value} className="checkbox">
          <input
            type="checkbox"
            name={props.name}
            value={option.value}
            defaultChecked={props.defaultValues.includes(option.value)}
            disabled={option.disabled}
          />{' '}
          {option.label}
          {option.hint && <span className="tag">{option.hint}</span>}
        </label>
      ))}
    </FieldGroup>
  );
}

/** The values checked under `name` (disabled boxes aren't sent, so aren't here). */
export function checked(data: FormData, name: string): string[] {
  return data.getAll(name).map(String);
}
