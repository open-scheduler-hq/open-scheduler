/** A file to choose, with a button: the browser's own input, unseen, is in it and keeps the keyboard. */
import UploadFileOutlined from '@mui/icons-material/UploadFileOutlined';
import Button from '@mui/material/Button';
import FormHelperText from '@mui/material/FormHelperText';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { FieldShell, useFieldParts } from './field-shell';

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
        {/* biome-ignore lint/a11y/useValidAriaRole: none, over MUI's `button`; the label's input is the control. */}
        <Button
          component="label"
          role={undefined}
          tabIndex={-1}
          startIcon={<UploadFileOutlined />}
          sx={{
            position: 'relative',
            '&:focus-within': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: '2px' },
          }}
        >
          {props.button}
          <input
            id={parts.id}
            type="file"
            accept={props.accept}
            aria-invalid={parts.error ? true : undefined}
            aria-describedby={parts.described}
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
        {props.chosen && (
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {props.chosen}
          </Typography>
        )}
      </Stack>
      {props.problem && (
        <FormHelperText id={parts.errorId} role="alert" className="field-error">
          {props.problem}
        </FormHelperText>
      )}
    </FieldShell>
  );
}
