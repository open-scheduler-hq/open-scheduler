/**
 * A part of a page that starts folded: what is over, a comment few people write, a group of a long list. What is in it
 * is in the page all the time, so a form sends it, but nobody sees, hears or reaches it with Tab until it's opened; nor
 * does the browser's own search in the page find it. A refusal doesn't open it either: a field that can be refused
 * doesn't belong in one.
 */
import ChevronRightOutlined from '@mui/icons-material/ChevronRightOutlined';
import Accordion from '@mui/material/Accordion';
import AccordionSummary from '@mui/material/AccordionSummary';
import { styled } from '@mui/material/styles';
import { type ReactNode, useId } from 'react';
import { CONTROL, CONTROL_TOUCH, TOUCH } from '../theme/theme';

/** A line of the page, not a box on it. */
const Fold = styled(Accordion)({ backgroundColor: 'transparent', '&::before': { display: 'none' } });

/** Only as wide as its text: a press beside it does nothing. */
const Summary = styled(AccordionSummary)(({ theme }) => {
  const { palette } = theme.vars ?? theme;
  return {
    flexDirection: 'row-reverse',
    gap: 6,
    width: 'fit-content',
    minHeight: CONTROL,
    padding: '0 6px 0 0',
    borderRadius: 6,
    ...theme.typography.button,
    color: palette.text.secondary,
    '&:hover': { color: palette.text.primary },
    [TOUCH]: { minHeight: CONTROL_TOUCH },
    '& .MuiAccordionSummary-content': { margin: 0, minWidth: 0, overflowWrap: 'anywhere' },
    '& .MuiAccordionSummary-expandIconWrapper': { color: 'inherit', '& > svg': { fontSize: 20 } },
    '& .MuiAccordionSummary-expandIconWrapper.Mui-expanded': { transform: 'rotate(90deg)' },
  };
});

export function Folded(props: {
  summary: string;
  /** For a part whose name is a heading of the page. */
  heading?: 'h2';
  /** Unfolded from the start: something in it is set. */
  open?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Fold
      disableGutters
      square
      defaultExpanded={props.open ?? false}
      slotProps={{
        heading: { component: props.heading ?? 'div' },
        // MUI's `region` is for the few parts one would go to by themselves; these are groups.
        region: { role: 'group' },
      }}
    >
      <Summary
        id={`${id}-name`}
        aria-controls={`${id}-content`}
        expandIcon={<ChevronRightOutlined />}
        {...(props.heading ? { sx: { typography: props.heading, color: 'text.primary' } } : {})}
      >
        {props.summary}
      </Summary>
      {props.children}
    </Fold>
  );
}
