/** A file to choose, with a button: the browser's own input, unseen, is in it and keeps the keyboard. */
import UploadFileOutlined from '@mui/icons-material/UploadFileOutlined';
import Button from '@mui/material/Button';
import FormHelperText from '@mui/material/FormHelperText';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import type { ComponentProps, ReactNode } from 'react';
import { EACH_ON_ITS_LINE, FieldShell, useFieldParts } from './field-shell';

/** The button by itself, for a field that shows more than a file's name (a picture). */
export function FileButton(props: {
  label: string;
  icon?: ReactNode;
  accept: string;
  disabled?: boolean;
  /** What the browser's own input has besides: its id, its error. */
  input?: ComponentProps<'input'>;
  onChoose(file: File): void;
}) {
  return (
    // biome-ignore lint/a11y/useValidAriaRole: none, over MUI's `button`; the label's input is the control.
    <Button
      component="label"
      role={undefined}
      tabIndex={-1}
      disabled={props.disabled ?? false}
      startIcon={props.icon}
      sx={{
        position: 'relative',
        '&:focus-within': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: '2px' },
      }}
    >
      {props.label}
      <input
        {...props.input}
        type="file"
        accept={props.accept}
        disabled={props.disabled ?? false}
        className="visually-hidden"
        onChange={(event) => {
          const input = event.currentTarget;
          const file = input.files?.[0];
          // Emptied once read, so choosing the same file again (fixed, after a refusal) reads it again.
          input.value = '';
          if (file) props.onChoose(file);
        }}
      />
    </Button>
  );
}

export function FileField(props: {
  name: string;
  label: string;
  hint?: string;
  /** What the page found wrong with the file, read out as it shows; a refusal of the form's shows without it. */
  problem?: string | null;
  /** The name of the file it holds, beside the button. */
  chosen?: string | null;
  /** What the button says ("Choose a file"). */
  button: string;
  accept: string;
  onChoose(file: File): void;
}) {
  const parts = useFieldParts(props.name, props.hint, props.problem ?? undefined);
  return (
    <FieldShell name={props.name} label={props.label} parts={parts} errorElsewhere={Boolean(props.problem)}>
      <Stack direction="row" sx={{ flexWrap: 'wrap', alignItems: 'center', gap: '6px 12px' }}>
        <FileButton
          label={props.button}
          icon={<UploadFileOutlined />}
          accept={props.accept}
          onChoose={props.onChoose}
          input={{ id: parts.id, 'aria-invalid': parts.error ? true : undefined, 'aria-describedby': parts.described }}
        />
        {props.chosen && (
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {props.chosen}
          </Typography>
        )}
      </Stack>
      {props.problem && (
        <FormHelperText id={parts.errorId} role="alert" className="field-error" sx={EACH_ON_ITS_LINE}>
          {props.problem}
        </FormHelperText>
      )}
    </FieldShell>
  );
}
