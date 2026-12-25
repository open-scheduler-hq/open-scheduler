/** A part of a page under a heading of its own, below its form or its list. */
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { type ReactNode, useId } from 'react';

const Block = styled('section')({ marginTop: 32 });

const Head = styled('div')({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px 16px',
  marginBottom: 12,
});

export function Part(props: {
  title: string;
  /** Beside the title: the button that adds to the part's list. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Block aria-labelledby={id}>
      <Head>
        <Typography variant="h2" id={id}>
          {props.title}
        </Typography>
        {props.actions}
      </Head>
      {props.children}
    </Block>
  );
}
