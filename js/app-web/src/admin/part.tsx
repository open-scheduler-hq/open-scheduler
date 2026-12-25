/** A part of a page under a heading of its own, below its form or its list. */
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { type ReactNode, useId } from 'react';

const Block = styled('section')({ marginTop: 32 });

export function Part(props: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <Block aria-labelledby={id}>
      <Typography variant="h2" id={id} sx={{ mb: 1.5 }}>
        {props.title}
      </Typography>
      {props.children}
    </Block>
  );
}
