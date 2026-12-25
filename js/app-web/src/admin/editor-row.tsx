/** What an editor of rows within a form is made of: a row's frame, and the fields only some choices need. */
import { styled } from '@mui/material/styles';
import { FRAMED } from './rows';

/**
 * A row that is no field itself (a field's definition, an approval stage): a fieldset in a frame, its fields under each
 * other. It may start with hidden inputs, as `FieldGroup` in a frame may not.
 */
export const RowFrame = styled('fieldset')(({ theme }) => ({
  ...theme.unstable_sx(FRAMED),
  minWidth: 0,
  margin: '0 0 12px',
  '& > legend': { ...theme.typography.subtitle1, float: 'left', width: '100%', padding: 0, marginBottom: 10 },
  '& > :not(legend, input, :last-child)': { marginBottom: 14 },
}));

/**
 * Fields that only count with a certain choice before them: hidden with another, never taken away, so that what was
 * typed is there again when the choice comes back. What is hidden is still sent.
 */
export const Extra = styled('div')({ display: 'grid', gap: 14, '&[hidden]': { display: 'none' } });
