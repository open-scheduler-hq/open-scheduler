/** A file to choose, with a button: the browser's own input, unseen, is in it and keeps the keyboard. */
import UploadFileOutlined from '@mui/icons-material/UploadFileOutlined';
import Button from '@mui/material/Button';
import { FieldShell, useFieldParts } from './field-shell';

export function FileField(props: {
  name: string;
  label: string;
  /** What the button says ("Choose a file"). */
  button: string;
  accept: string;
  onChoose(file: File): void;
}) {
  const parts = useFieldParts(props.name, undefined);
  return (
    <FieldShell name={props.name} label={props.label} parts={parts}>
      {/* biome-ignore lint/a11y/useValidAriaRole: none, over MUI's `button`; the label's input is the control. */}
      <Button
        component="label"
        role={undefined}
        tabIndex={-1}
        startIcon={<UploadFileOutlined />}
        sx={{
          position: 'relative',
          alignSelf: 'flex-start',
          '&:focus-within': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: '2px' },
        }}
      >
        {props.button}
        <input
          id={parts.id}
          type="file"
          accept={props.accept}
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
    </FieldShell>
  );
}
