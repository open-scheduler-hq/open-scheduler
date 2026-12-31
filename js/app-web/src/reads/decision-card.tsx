/**
 * A request's card with its decision in it: its title, its facts, and "Add a comment" with Approve and Decline. By the
 * card's own width (the side bar may be folded): where there is room the three stand beside each other, the buttons at
 * the right edge and at the same place in every card, so one can go down the list with the mouse; with less room the
 * facts go under the title, and on a phone all is one under the other. In the page they are always in that order, for
 * Tab and a screen reader. Beside the rest, the comment's field opens under it all, at the buttons' edge: nothing
 * moves from under the mouse.
 */
import Card from '@mui/material/Card';
import { styled } from '@mui/material/styles';
import type { ReactNode } from 'react';

/** Room for the decision beside what it is about. */
const BESIDE = '@container decision (min-width: 40rem)';
/** Room for the title, the facts, in two columns if they are many, and the decision, all beside each other. */
export const THREE = '@container decision (min-width: 62rem)';

const Parts = styled('div')({
  display: 'grid',
  gap: 10,
  padding: 16,
  [BESIDE]: {
    // The last is as wide as its buttons, which are the same in every card.
    gridTemplateColumns: 'minmax(0, 1fr) max-content',
    gridTemplateRows: 'auto 1fr',
    gap: '0 20px',
    paddingBlock: 12,
    '& > .decision-about': { gridRow: '1 / span 2' },
    // The parts of the decision are parts of the card: what unfolds the comment, its field, the buttons, a refusal.
    '& > .decision-parts, & > .decision-parts > .MuiAccordion-root': { display: 'contents' },
    // Its text in the title's line.
    '& .MuiAccordion-root:has(.decision-comment) > .MuiAccordion-heading': {
      gridColumn: 2,
      gridRow: 1,
      marginTop: -6,
    },
    '& .MuiCollapse-root:has(.decision-comment)': { gridColumn: '1 / -1', gridRow: 3 },
    '& .decision-comment': { marginInlineStart: 'auto', paddingTop: 12 }, // under the buttons, as wide as elsewhere
    '& > .decision-parts > .actions': { gridColumn: 2, gridRow: 2, alignSelf: 'start', marginTop: 4 },
    '& > .decision-parts > .actions ~ *': { gridColumn: '1 / -1', gridRow: 4, marginTop: 12 },
  },
});

const About = styled('div')({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: 10,
  alignContent: 'start',
  // A long name of a fact takes two lines rather than the facts' room.
  [BESIDE]: { '& dl': { gridTemplateColumns: 'fit-content(7.5rem) minmax(0, 1fr)', rowGap: 2 } },
  [THREE]: {
    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 2fr)',
    columnGap: 20,
    '& dl': { gridTemplateColumns: 'fit-content(12rem) minmax(0, 1fr)' },
  },
});

const Facts = styled('div')({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 10, alignContent: 'start' });

/** `children`: the decision (`DecisionActions`). `row`: the request's id, by which its list finds the card. */
export function DecisionCard(props: { row: string; title: ReactNode; facts: ReactNode; children: ReactNode }) {
  return (
    <Card component="li" className="decision" data-row={props.row} sx={{ container: 'decision / inline-size' }}>
      <Parts>
        <About className="decision-about">
          <div>{props.title}</div>
          <Facts>{props.facts}</Facts>
        </About>
        {props.children}
      </Parts>
    </Card>
  );
}
