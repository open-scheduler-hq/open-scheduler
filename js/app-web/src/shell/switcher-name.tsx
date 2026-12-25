/** The name on a switcher in the header: a long one ends in an ellipsis rather than push the rest off the line. */
import { styled } from '@mui/material/styles';

export const SwitcherName = styled('span')({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});
