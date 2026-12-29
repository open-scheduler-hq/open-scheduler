/**
 * Days and times picked in Equipment's zone (M10 spec §6.3), in the forms that book, change and take out of service:
 * one day and time, and a start and an end over several days.
 */
import Box from '@mui/material/Box';
import FormHelperText from '@mui/material/FormHelperText';
import { useId } from 'react';
import { DayField, TimeField } from '../../ui/day-field';
import { useFormState } from '../../ui/form';

/**
 * A day and a time, in Equipment's zone, side by side; `name` is what a refusal names (the form's focus lands on the
 * day), `error` a text of the page's own. What is wrong with the two is said once, under both.
 */
export function DayAndTime(props: {
  name: string;
  dayLabel: string;
  timeLabel: string;
  day: string;
  time: string;
  /** In minutes. */
  step: number;
  error?: string | undefined;
  /** Neither can be left empty, so neither has a clear button. */
  required?: boolean;
  onChange(next: { day: string; time: string }): void;
}) {
  const { errors } = useFormState();
  const id = useId();
  const error = props.error ?? errors[props.name];
  const shared = { error, errorId: id, showError: false, required: props.required ?? false };
  return (
    <Box
      data-field={props.name}
      sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 7fr) minmax(0, 6fr)', gap: 1.5, alignItems: 'start' }}
    >
      <DayField
        {...shared}
        name={`${props.name}_day`}
        label={props.dayLabel}
        value={props.day}
        onChange={(day) => props.onChange({ day, time: props.time })}
      />
      <TimeField
        {...shared}
        name={`${props.name}_time`}
        label={props.timeLabel}
        step={props.step}
        value={props.time}
        onChange={(time) => props.onChange({ day: props.day, time })}
      />
      {error && (
        <FormHelperText id={id} error sx={{ gridColumn: '1 / -1', mt: -1 }}>
          {error}
        </FormHelperText>
      )}
    </Box>
  );
}
