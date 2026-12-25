/**
 * MUI's checkbox, held by the page (`checked`) or by its form. A form holds it as it holds a text field: it shows
 * `defaultChecked`, also when that is read again, until a person presses it. MUI's own keeps the first
 * `defaultChecked` it was given, so a form would show, and its next save undo, what someone else has changed since.
 */
import Checkbox, { type CheckboxProps } from '@mui/material/Checkbox';
import { useState } from 'react';

type HeldBoxProps = Omit<CheckboxProps, 'checked' | 'defaultChecked'> & {
  checked?: boolean | undefined;
  defaultChecked?: boolean | undefined;
};

export function HeldBox({ checked, defaultChecked = false, onChange, ...props }: HeldBoxProps) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  return (
    <Checkbox
      {...props}
      checked={checked ?? chosen ?? defaultChecked}
      onChange={(event, now) => {
        setChosen(now);
        onChange?.(event, now);
      }}
    />
  );
}
