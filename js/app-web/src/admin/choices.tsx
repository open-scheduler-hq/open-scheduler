/**
 * One box or one radio beside its text, for a group of choices the page builds itself (a radio with more under it, a
 * nested list). The whole line is what a finger presses. A group that is only boxes is `Checkboxes`, a single box of a
 * form `CheckboxField` (ui/field.tsx).
 */
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { ChangeEvent, ReactNode } from 'react';
import { HeldBox } from '../ui/held-box';

/** The lines of a group, under each other; `nested`: under the choice they belong to. */
export const ChoiceList = styled('div', { shouldForwardProp: (name) => name !== 'nested' })<{ nested?: boolean }>(
  ({ nested }) => ({ display: 'grid', justifyItems: 'start', ...(nested ? { paddingInlineStart: 28 } : {}) }),
);

interface Line {
  name?: string;
  value?: string;
  label: ReactNode;
  /** Under the label, and part of the choice's name. */
  hint?: string | undefined;
  disabled?: boolean;
  /** How deep it lies in the tree it is a choice of: it stands in that far. */
  depth?: number;
  onChange?(checked: boolean): void;
}

/** A box is held by the page (`checked`) or by the form, from `defaultChecked` on. */
interface Box extends Line {
  kind: 'checkbox';
  checked?: boolean;
  defaultChecked?: boolean;
}

/** A radio always by the page: nothing tells one that the choice of another took it back, so it would stay drawn. */
interface OneOf extends Line {
  kind: 'radio';
  checked: boolean;
}

export function ChoiceLine(props: Box | OneOf) {
  const control = {
    name: props.name,
    ...(props.value === undefined ? {} : { value: props.value }),
    onChange: (event: ChangeEvent<HTMLInputElement>) => props.onChange?.(event.target.checked),
  };
  return (
    <FormControlLabel
      disabled={props.disabled ?? false}
      data-depth={props.depth}
      sx={{
        alignItems: 'flex-start',
        mr: 0,
        // MUI's own, which puts the box in line with the text above; each step of the tree more.
        ml: `${-11 + (props.depth ?? 0) * 22}px`,
        // The text's first line beside the box, which is larger for a finger.
        // A name without a space wraps too.
        '& .MuiFormControlLabel-label': {
          pt: '7px',
          minWidth: 0,
          overflowWrap: 'anywhere',
          '@media (pointer: coarse)': { pt: '12px' },
        },
      }}
      control={
        props.kind === 'radio' ? (
          <Radio {...control} checked={props.checked} />
        ) : (
          <HeldBox {...control} checked={props.checked} defaultChecked={props.defaultChecked} />
        )
      }
      label={
        props.hint ? (
          <>
            {props.label}{' '}
            <Typography component="span" variant="body2" sx={{ display: 'block', color: 'text.secondary' }}>
              {props.hint}
            </Typography>
          </>
        ) : (
          props.label
        )
      }
    />
  );
}
