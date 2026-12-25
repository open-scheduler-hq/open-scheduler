/** How an editor of several rows looks (a calendar's holidays, a type's fields): each row in a frame of its own. */
import CloseOutlined from '@mui/icons-material/CloseOutlined';
import IconButton from '@mui/material/IconButton';
import { styled } from '@mui/material/styles';
import { useI18n } from '../i18n/provider';

/** For a `FieldGroup`: a frame around it, its legend inside, above everything. */
export const FRAMED = {
  border: '1px solid',
  borderColor: 'divider',
  borderRadius: '10px',
  px: 2,
  pt: 1.5,
  pb: 2,
  // A fieldset draws its legend into its edge; as a float it stands in the box like any heading.
  '& > legend': { float: 'left', width: '100%', p: 0, mb: 1.25 },
  '& > legend + *': { clear: 'both' },
} as const;

/** A row's controls side by side (a day's start, end and "Remove"), their buttons in line with the fields' boxes. */
export const Line = styled('div')({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'flex-end',
  gap: 8,
  '& > .field': { flex: '0 1 8rem', minWidth: '7.25rem' },
  '& + &': { marginTop: 8 },
});

/** Takes a line of hours away: a cross at its end, so that the line fits beside its day's name and on a phone. */
export function RemoveHours(props: { onClick(): void }) {
  const { t } = useI18n();
  const name = t('app.calendars.removeHours');
  return (
    <IconButton aria-label={name} title={name} onClick={props.onClick} sx={{ color: 'text.secondary' }}>
      <CloseOutlined fontSize="small" />
    </IconButton>
  );
}
