/**
 * What every field of a form has around its control: the label above, the refusal and the hint under it, each with an
 * id of its own, so the control is described by both.
 */
import FormControl, { type FormControlProps } from '@mui/material/FormControl';
import FormHelperText from '@mui/material/FormHelperText';
import InputLabel from '@mui/material/InputLabel';
import {
  type ClipboardEventHandler,
  type FocusEventHandler,
  type FormEventHandler,
  type KeyboardEventHandler,
  type ReactNode,
  type Ref,
  useId,
} from 'react';
import { TOUCH } from '../theme/theme';
import { useFormState } from './form';

export interface FieldParts {
  /** The control's id. */
  id: string;
  /** The label's, for a control a `<label for>` doesn't reach. */
  labelId: string;
  hint: string | undefined;
  error: string | undefined;
  /** The error's text: its own, or one that two fields share. */
  errorId: string;
  /** The control's `aria-describedby`: the hint, then the refusal. */
  described: string | undefined;
}

/**
 * A field's ids and its refusal in the form around it; `own`: an error of the page's own, shown as a refusal's is, with
 * `errorId` when another field is described by it too.
 */
export function useFieldParts(name: string, hint: string | undefined, own?: string, errorId?: string): FieldParts {
  const { errors } = useFormState();
  const id = useId();
  const error = own || errors[name];
  const ofError = errorId ?? `${id}-error`;
  const described = [hint ? `${id}-hint` : null, error ? ofError : null].filter(Boolean).join(' ');
  return { id, labelId: `${id}-label`, hint, error, errorId: ofError, described: described || undefined };
}

/** Where a checkbox's label begins: 20 px of box and its room, 11 px of which MUI lets hang out at the left. */
const UNDER_LABEL = { ml: '23px', [TOUCH]: { ml: '33px' } };

/** A refusal that says more than one thing. */
export const EACH_ON_ITS_LINE = { whiteSpace: 'pre-line' } as const;

/** The refusal and the hint, which stays readable beside it. */
export function FieldTexts(props: { parts: FieldParts; indent?: boolean; group?: boolean }) {
  const { id, error, errorId, hint } = props.parts;
  const sx = { ...(props.indent ? UNDER_LABEL : {}), ...(props.group ? { mt: 0, mb: 1 } : {}) };
  return (
    <>
      {error && (
        <FormHelperText id={errorId} className="field-error" sx={{ ...sx, ...EACH_ON_ITS_LINE }}>
          {error}
        </FormHelperText>
      )}
      {hint && (
        <FormHelperText id={`${id}-hint`} error={false} sx={sx}>
          {hint}
        </FormHelperText>
      )}
    </>
  );
}

/** The box of one field, whatever control is in it: a row or a group of fields says how wide each `.field` in it is. */
export function FieldBox({ className, ...props }: FormControlProps & { 'data-field'?: string }) {
  return <FormControl {...props} className={className ? `field ${className}` : 'field'} />;
}

export function FieldShell(props: {
  name: string;
  label: string;
  parts: FieldParts;
  disabled?: boolean | undefined;
  required?: boolean | undefined;
  className?: string | undefined;
  /** For a control that isn't one of the browser's: a click on the label goes to it. */
  onLabel?: (() => void) | undefined;
  onKeyDownCapture?: KeyboardEventHandler<HTMLDivElement> | undefined;
  onInputCapture?: FormEventHandler<HTMLDivElement> | undefined;
  onPasteCapture?: ClipboardEventHandler<HTMLDivElement> | undefined;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement> | undefined;
  onKeyUp?: KeyboardEventHandler<HTMLDivElement> | undefined;
  onBlur?: FocusEventHandler<HTMLDivElement> | undefined;
  /** Whether another field shows the error's text (day-field.tsx). */
  errorElsewhere?: boolean | undefined;
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const { parts } = props;
  return (
    <FieldBox
      ref={props.ref}
      className={props.className}
      data-field={props.name}
      error={Boolean(parts.error)}
      disabled={props.disabled ?? false}
      required={props.required ?? false}
      onKeyDownCapture={props.onKeyDownCapture}
      onInputCapture={props.onInputCapture}
      onPasteCapture={props.onPasteCapture}
      onKeyDown={props.onKeyDown}
      onKeyUp={props.onKeyUp}
      onBlur={props.onBlur}
    >
      {/* No star: the label's text is the field's name. That it's required, the control says. */}
      <InputLabel
        id={parts.labelId}
        required={false}
        shrink
        {...(props.onLabel ? { component: 'span', onClick: props.onLabel } : { htmlFor: parts.id })}
      >
        {props.label}
      </InputLabel>
      {props.children}
      <FieldTexts parts={props.errorElsewhere ? { ...parts, error: undefined } : parts} />
    </FieldBox>
  );
}
