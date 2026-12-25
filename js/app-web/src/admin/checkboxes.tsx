/**
 * A group of checkboxes that is one field of a `Form`: its checked values are sent under
 * `name`; a disabled option (a synced group) shows as it is and is neither changeable nor sent.
 */
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import FormControlLabel from '@mui/material/FormControlLabel';
import Typography from '@mui/material/Typography';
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
      {props.options.length === 0 && props.empty ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {props.empty}
        </Typography>
      ) : null}
      {props.options.map((option) => (
        <FormControlLabel
          key={option.value}
          disabled={option.disabled ?? false}
          sx={{ display: 'flex', mr: 0 }}
          control={
            <Checkbox
              name={props.name}
              value={option.value}
              defaultChecked={props.defaultValues.includes(option.value)}
            />
          }
          label={
            option.hint ? (
              <>
                {option.label} <Chip component="span" size="small" variant="outlined" label={option.hint} />
              </>
            ) : (
              option.label
            )
          }
        />
      ))}
    </FieldGroup>
  );
}

/** The values checked under `name` (disabled boxes aren't sent, so aren't here). */
export function checked(data: FormData, name: string): string[] {
  return data.getAll(name).map(String);
}
