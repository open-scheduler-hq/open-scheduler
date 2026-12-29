/** The end of a thing's own page: the button that deletes it, apart from everything else, and why it was refused. */
import { styled } from '@mui/material/styles';
import { type ReactNode, useId } from 'react';
import { ConfirmButton } from '../ui/confirm-button';
import { RowRefusal } from './list';

const Zone = styled('section')(({ theme }) => ({
  marginTop: 32,
  paddingTop: 20,
  borderTop: `1px solid ${(theme.vars ?? theme).palette.divider}`,
}));

export function DeleteZone(props: {
  label: string;
  confirm: string;
  /** What else goes with it, said beside the question. */
  question?: string;
  refusal: ReactNode;
  onDelete(): void;
}) {
  const id = useId();
  return (
    <Zone aria-labelledby={id}>
      <h2 id={id} className="visually-hidden">
        {props.label}
      </h2>
      <ConfirmButton
        label={props.label}
        confirm={props.confirm}
        {...(props.question ? { question: props.question } : {})}
        onConfirm={props.onDelete}
      />
      {props.refusal && <RowRefusal>{props.refusal}</RowRefusal>}
    </Zone>
  );
}
