/**
 * The products an installation offers, a card each: its name, what it is for, and what the page puts under them (its
 * state, a button, its wizard). The cards of a row are as high as each other, their buttons in line; `uneven` while a
 * wizard is open in one, so that the others don't grow with it.
 */
import Card from '@mui/material/Card';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { ReactNode } from 'react';

const List = styled('ul')({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 18rem), 1fr))',
  gap: 16,
  margin: 0,
  padding: 0,
  listStyle: 'none',
});

export function ProductCards(props: { uneven?: boolean; children: ReactNode }) {
  return <List sx={props.uneven ? { alignItems: 'start' } : {}}>{props.children}</List>;
}

export function ProductCard(props: {
  name: string;
  description: string;
  /** The name's level, for a page that has no step's or part's heading over the cards. */
  heading?: 'h2';
  children?: ReactNode;
}) {
  return (
    <Card component="li" sx={{ display: 'flex', flexDirection: 'column', gap: 2, p: 2.25 }}>
      <div>
        <Typography variant="h3" component={props.heading ?? 'h3'}>
          {props.name}
        </Typography>
        <Typography sx={{ color: 'text.secondary', mt: 0.5 }}>{props.description}</Typography>
      </div>
      <ProductFoot>{props.children}</ProductFoot>
    </Card>
  );
}

const ProductFoot = styled('div')({ marginTop: 'auto' });
