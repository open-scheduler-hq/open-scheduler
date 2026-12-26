/** A labelled field whose refusal is tied to it (`aria-invalid`, `aria-describedby`), inside a `Form`. */
import Box from '@mui/material/Box';
import FormControl from '@mui/material/FormControl';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormLabel from '@mui/material/FormLabel';
import ListSubheader from '@mui/material/ListSubheader';
import MenuItem from '@mui/material/MenuItem';
import OutlinedInput from '@mui/material/OutlinedInput';
import Select from '@mui/material/Select';
import type { SxProps, Theme } from '@mui/material/styles';
import {
  type ChangeEvent,
  type ComponentProps,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
  useState,
} from 'react';
import { CONTROL, CONTROL_TOUCH, TOUCH } from '../theme/theme';
import { FieldShell, FieldTexts, useFieldParts } from './field-shell';
import { FLOATING } from './floating';
import { HeldBox } from './held-box';
import { useTouch } from './pointer';

/** What a line of text can be. A day and a time have fields of their own (day-field.tsx). */
export type FieldType = 'text' | 'email' | 'password' | 'url' | 'tel' | 'search' | 'number' | 'color';

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'name' | 'id' | 'type' | 'className' | 'size'>;

/** The swatch's edge: seen around white on a light page, and around a colour like the ground in both themes. */
const EDGE = { border: '1px solid', borderColor: 'control.border', borderRadius: '5px' } as const;

/**
 * A colour's field: the browser's control fills it, so a press anywhere opens the palette, but draws only a small swatch
 * at its start; the value stands beside that (`ColorCode`).
 */
const COLOR = {
  pr: 0,
  '& input': {
    boxSizing: 'border-box',
    height: CONTROL,
    p: '0 12px',
    cursor: 'pointer',
    [TOUCH]: { height: CONTROL_TOUCH },
  },
  '& input:disabled': { cursor: 'default' },
  '& input::-webkit-color-swatch-wrapper': { width: 20, height: '100%', p: 0, display: 'flex', alignItems: 'center' },
  '& input::-webkit-color-swatch': { boxSizing: 'border-box', flex: 'none', width: 20, height: 20, ...EDGE },
  '& input::-moz-color-swatch': { boxSizing: 'border-box', width: 20, height: 20, m: 0, ...EDGE },
} as const;

/** The value in letters, over the control; a screen reader has it from that. */
function ColorCode(props: { value: string }) {
  return (
    <Box
      component="span"
      className="color-code"
      aria-hidden="true"
      sx={{ position: 'absolute', left: 42, pointerEvents: 'none', fontVariantNumeric: 'tabular-nums' }}
    >
      {props.value.toUpperCase()}
    </Box>
  );
}

export function Field(
  props: {
    name: string;
    label: string;
    hint?: string;
    type?: FieldType;
    className?: string;
    ref?: Ref<HTMLInputElement>;
  } & InputProps,
) {
  const { name, label, hint, type = 'text', className, ref, ...input } = props;
  const parts = useFieldParts(name, hint);
  // What was picked, where the form holds the value; browsers start with black.
  const [picked, setPicked] = useState(String(input.defaultValue || '#000000'));
  const color = type === 'color';
  return (
    <FieldShell
      name={name}
      label={label}
      parts={parts}
      disabled={input.disabled}
      required={input.required}
      className={className}
    >
      <OutlinedInput
        id={parts.id}
        name={name}
        type={type}
        inputRef={ref}
        {...(color
          ? {
              sx: COLOR,
              endAdornment: <ColorCode value={String(input.value ?? picked)} />,
            }
          : {})}
        // The attributes and the events are the control's own, not those of MUI's box around it.
        slotProps={{
          input: {
            ...input,
            ...(color
              ? {
                  onChange: (event: ChangeEvent<HTMLInputElement>) => {
                    setPicked(event.currentTarget.value);
                    input.onChange?.(event);
                  },
                }
              : {}),
            'aria-invalid': parts.error ? true : undefined,
            'aria-describedby': parts.described,
          },
        }}
      />
    </FieldShell>
  );
}

/** One choice of a list. */
export interface Choice {
  value: string;
  label: string;
  /** The heading it stands under; those without one come first, the groups in first-seen order. */
  group?: string;
  /** A sign before the label (a type's colour, a person's initials), for the eye alone: hidden from screen readers. */
  icon?: ReactNode;
}

/** The group's name in an open list. MUI makes every entry a choice; this one is none, and takes nothing of that. */
function GroupName(props: { id: string; children: ReactNode }) {
  return (
    <ListSubheader id={props.id} role="presentation" disableSticky sx={{ lineHeight: '32px', px: 1.25 }}>
      {props.children}
    </ListSubheader>
  );
}

/**
 * A labelled list of choices, as `Field` is for text: MUI's menu with a mouse, the system's own list with a finger. As
 * the browser's own does, it shows and sends its first choice when it has no value, or one it doesn't hold.
 */
export function SelectField(props: {
  name: string;
  label: string;
  hint?: string;
  options: readonly Choice[];
  value?: string;
  defaultValue?: string;
  required?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
  onChange?(value: string): void;
}) {
  const { name, label, hint, options, disabled = false, required = false } = props;
  const parts = useFieldParts(name, hint);
  const touch = useTouch();
  const [picked, setPicked] = useState(props.defaultValue);
  const groups = [...new Set(options.flatMap((option) => (option.group === undefined ? [] : [option.group])))];
  const plain = options.filter((option) => option.group === undefined);
  const inOrder = [...plain, ...groups.flatMap((group) => options.filter((option) => option.group === group))];
  const wanted = props.value ?? picked;
  const shown = options.some((option) => option.value === wanted) ? (wanted ?? '') : (inOrder[0]?.value ?? '');
  const change = (value: string) => {
    setPicked(value);
    props.onChange?.(value);
  };
  const item = (option: Choice, describedBy?: string) => (
    <MenuItem key={option.value} value={option.value} aria-describedby={describedBy} sx={{ whiteSpace: 'normal' }}>
      {option.icon ? (
        <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          {option.icon}
          <span>{option.label}</span>
        </Box>
      ) : (
        option.label || '\u00a0'
      )}
    </MenuItem>
  );
  const native = (option: Choice) => (
    <option key={option.value} value={option.value}>
      {option.label}
    </option>
  );
  return (
    <FieldShell
      name={name}
      label={label}
      parts={parts}
      disabled={disabled}
      required={required}
      className={props.className}
      onLabel={touch ? undefined : () => document.getElementById(parts.id)?.focus()}
    >
      {touch ? (
        <Select
          native
          name={name}
          value={shown}
          // The system's own list has only text: the sign of the one chosen stands before it.
          startAdornment={options.find((option) => option.value === shown)?.icon}
          onChange={(event) => change(event.target.value)}
          autoFocus={props.autoFocus ?? false}
          inputProps={{
            id: parts.id,
            'aria-invalid': parts.error ? true : undefined,
            'aria-describedby': parts.described,
          }}
        >
          {plain.map(native)}
          {groups.map((group) => (
            <optgroup key={group} label={group}>
              {options.filter((option) => option.group === group).map(native)}
            </optgroup>
          ))}
        </Select>
      ) : (
        <Select
          name={name}
          value={shown}
          onChange={(event) => change(event.target.value)}
          autoFocus={props.autoFocus ?? false}
          displayEmpty
          labelId={parts.labelId}
          SelectDisplayProps={{ id: parts.id, 'aria-describedby': parts.described }}
          MenuProps={{ ...FLOATING, slotProps: { paper: { sx: { maxHeight: 360 } } } }}
        >
          {plain.map((option) => item(option))}
          {groups.flatMap((group, index) => [
            <GroupName key={`group ${group}`} id={`${parts.id}-group-${index}`}>
              {group}
            </GroupName>,
            ...options
              .filter((option) => option.group === group)
              .map((option) => item(option, `${parts.id}-group-${index}`)),
          ])}
        </Select>
      )}
    </FieldShell>
  );
}

/** A labelled text area, as `Field` is for a line (one value per line: domains, scopes). */
export function TextAreaField(
  props: {
    name: string;
    label: string;
    hint?: string;
    className?: string;
    ref?: Ref<HTMLTextAreaElement>;
  } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'name' | 'id' | 'className' | 'rows' | 'cols'> & {
      /** The lines it shows; the person can pull it taller. */
      rows?: number;
    },
) {
  const { name, label, hint, className, rows = 3, ref, ...area } = props;
  const parts = useFieldParts(name, hint);
  const input: ComponentProps<'textarea'> = {
    ...area,
    rows,
    'aria-invalid': parts.error ? true : undefined,
    'aria-describedby': parts.described,
  };
  return (
    <FieldShell
      name={name}
      label={label}
      parts={parts}
      disabled={area.disabled}
      required={area.required}
      className={className}
    >
      <OutlinedInput
        id={parts.id}
        name={name}
        multiline
        // The browser's own: MUI's draws a second, hidden one to measure the text by.
        inputComponent="textarea"
        inputRef={ref}
        inputProps={input}
        sx={{ '& textarea': { display: 'block', resize: 'vertical' } }}
      />
    </FieldShell>
  );
}

/**
 * A group of controls that is one field of a `Form` (`name`: what a refusal names, `data-field`): a fieldset with its
 * legend, a hint, and the field's error tied to it; a refusal makes it focusable and invalid, so the form's focus
 * lands on it.
 */
export function FieldGroup(props: {
  name: string;
  legend: string;
  hint?: string;
  /** An error of the page's own, shown as a refusal's is. */
  error?: string;
  className?: string;
  /** The group's own box: a frame around it, its content side by side. */
  sx?: SxProps<Theme>;
  children: ReactNode;
}) {
  const { sx = [] } = props;
  const parts = useFieldParts(props.name, props.hint, props.error);
  return (
    <FormControl
      component="fieldset"
      error={Boolean(parts.error)}
      className={props.className ? `field field-group ${props.className}` : 'field field-group'}
      data-field={props.name}
      aria-invalid={parts.error ? true : undefined}
      aria-describedby={parts.described}
      tabIndex={parts.error ? -1 : undefined}
      sx={[
        {
          minWidth: 0,
          // What pages put into it flows as in any part of the page; only fields and buttons keep a distance.
          display: 'block',
          '& > .field:not(:last-child), & > fieldset:not(:last-child)': { mb: 1.75 },
          '& > button': { mt: 1 },
          '& > :is(.field, fieldset) + button': { mt: 0 },
          // Fields a page puts into a box of its own keep the same distance, unless that box says another.
          ':where(&) > :where(div:not([hidden]):has(> .field + .field))': { display: 'grid', gap: '14px' },
        },
        ...(Array.isArray(sx) ? sx : [sx]),
        parts.error ? { pl: 1.25, borderLeft: '3px solid', borderColor: 'error.main' } : {},
      ]}
    >
      <FormLabel component="legend" required={false} sx={{ mb: 0.75, '&.Mui-focused': { color: 'text.primary' } }}>
        {props.legend}
      </FormLabel>
      {/* What it is about stands before the controls, however many they are. */}
      <FieldTexts parts={{ ...parts, error: undefined }} group />
      {props.children}
      <FieldTexts parts={{ ...parts, hint: undefined }} />
    </FormControl>
  );
}

/** A labelled checkbox of a `Form` (sent as `on` when checked), with a hint and its error. */
export function CheckboxField(props: {
  name: string;
  label: string;
  hint?: string | undefined;
  /** Held by the page; without it, by the form, from `defaultChecked` on. */
  checked?: boolean;
  defaultChecked?: boolean;
  disabled?: boolean;
  onChange?(checked: boolean): void;
}) {
  const parts = useFieldParts(props.name, props.hint);
  return (
    <FormControl
      error={Boolean(parts.error)}
      disabled={props.disabled ?? false}
      className="field checkbox-field"
      data-field={props.name}
    >
      <FormControlLabel
        label={props.label}
        sx={{ alignItems: 'flex-start', mr: 0, '& .MuiFormControlLabel-label': { pt: '7px', [TOUCH]: { pt: '12px' } } }}
        control={
          <HeldBox
            name={props.name}
            checked={props.checked}
            defaultChecked={props.defaultChecked}
            onChange={(_, checked) => props.onChange?.(checked)}
            // As high as its line of text: what a finger may press reaches past it, the hint under it stays near.
            sx={{ mb: '-8px', [TOUCH]: { mb: '-10px' } }}
            slotProps={{
              input: { 'aria-invalid': parts.error ? true : undefined, 'aria-describedby': parts.described },
            }}
          />
        }
      />
      <FieldTexts parts={parts} indent />
    </FormControl>
  );
}
