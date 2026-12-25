/** The form that makes a new entry of the list under it, in a card of its own while it is open. */
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';
import { type ReactNode, useId } from 'react';

export function NewCard(props: {
  /** Its heading; none where the form's own name says enough. */
  title?: string;
  children: ReactNode;
}) {
  const id = useId();
  if (props.title === undefined) return <Card sx={{ p: 2.5, mb: 3 }}>{props.children}</Card>;
  return (
    <Card component="section" aria-labelledby={id} sx={{ p: 2.5, mb: 3 }}>
      <Typography variant="h2" id={id} sx={{ mb: 2 }}>
        {props.title}
      </Typography>
      {props.children}
    </Card>
  );
}
