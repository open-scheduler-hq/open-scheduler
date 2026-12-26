/**
 * The hours of a day, a line each: from, to and what takes them away, and one button that adds a line. A line's fields
 * are named "Start" and "End" for a screen reader, in the group that has the day's name; nobody sees the names, a dash
 * between the two times says as much. What refuses a time stands under its line, as wide as that. On a phone the button
 * stands beside the day's name, over the lines, and so before them.
 */
import AddOutlined from '@mui/icons-material/AddOutlined';
import CloseOutlined from '@mui/icons-material/CloseOutlined';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import { styled, type Theme } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useI18n } from '../i18n/provider';
import { CONTROL, CONTROL_TOUCH, TOUCH } from '../theme/theme';
import { TimeField } from '../ui/day-field';

/** From one time to another, its end as a time field shows it (midnight as `00:00`). */
export interface Interval {
  id: number;
  start: string;
  end: string;
}

let next = 0;
export function intervalOf(hours: { start: string; end: string }): Interval {
  next += 1;
  return { id: next, start: hours.start, end: hours.end };
}

export const NINE_TO_FIVE = { start: '09:00', end: '17:00' };

/** For screen readers alone. */
const UNSEEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
} as const;

/**
 * Under each other, the button beside the last of them. On a phone it stands over the first, at the end of the name's
 * line: at the top of the group around them, or as far under it as that says.
 */
const Hours = styled('div')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, auto) auto',
  justifyContent: 'start',
  gap: '6px 0',
  '& > :not(button)': { gridColumn: 1 },
  '& > button': { gridColumn: 2, alignSelf: 'start', color: (theme.vars ?? theme).palette.text.secondary },
  [theme.breakpoints.down('sm')]: {
    gridTemplateColumns: 'minmax(0, 1fr)',
    justifyContent: 'stretch',
    '& > button': { position: 'absolute', top: 'var(--hours-top, 0px)', right: 0 },
  },
}));

const HoursLine = styled('div')(({ theme }) => ({
  position: 'relative',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 8rem) 16px minmax(0, 8rem) auto',
  [theme.breakpoints.down('sm')]: { gridTemplateColumns: 'minmax(0, 1fr) 16px minmax(0, 1fr) auto' },
  alignItems: 'start',
  '&::before': {
    content: ['"–"', '"–" / ""'],
    gridArea: '1 / 2',
    placeSelf: 'center',
    color: (theme.vars ?? theme).palette.text.secondary,
  },
  '& .MuiInputLabel-root': UNSEEN,
  '& > .field:nth-of-type(1), & > .field:nth-of-type(1) > .MuiInputBase-root, & > .field:nth-of-type(1) > .MuiFormControl-root':
    { gridArea: '1 / 1' },
  '& > .field:nth-of-type(2), & > .field:nth-of-type(2) > .MuiInputBase-root, & > .field:nth-of-type(2) > .MuiFormControl-root':
    { gridArea: '1 / 3' },
  '& > button': { gridArea: '1 / 4' },
  // Refused: the texts take a row of the line each, rather than the narrow place under their field, and go on under
  // the button that adds a line.
  '&:has(.field-error) > .field': { display: 'contents' },
  '& .field-error': { gridColumn: '1 / -1', [theme.breakpoints.up('sm')]: { marginInlineEnd: -CONTROL } },
  // Where there is no room for the clock: a press on the field opens it all the same.
  [`@media (max-width: 374.98px), (min-width: ${theme.breakpoints.values.sm}px) and (pointer: coarse)`]: {
    '& input::-webkit-calendar-picker-indicator': { display: 'none' },
  },
}));

/**
 * As the cross beside it: a sign alone, but on a day without hours, where its words are all there is to press. A list
 * of days on a phone may have no room for them beside what the day says.
 */
const AddHours = styled(Button)({
  minWidth: CONTROL,
  paddingInline: 6,
  [TOUCH]: { minWidth: CONTROL_TOUCH },
  '& .MuiButton-startIcon': { margin: 0, '& > svg': { fontSize: 20 } },
  '&:not([data-words]) > .words': UNSEEN,
  '&[data-words] .MuiButton-startIcon': { marginInlineEnd: 6 },
  '@container days (max-width: 319.98px)': {
    '& > .words': UNSEEN,
    '&[data-words] .MuiButton-startIcon': { marginInlineEnd: 0 },
  },
});

/** `name`: what its lines' fields are named after (`weeks.0.days.mon`); `none`: what is said when it has none. */
export function HoursLines(props: {
  name: string;
  hours: readonly Interval[];
  none?: string;
  onChange(update: (hours: Interval[]) => Interval[]): void;
}) {
  const { t } = useI18n();
  const phone = useMediaQuery((theme: Theme) => theme.breakpoints.down('sm'), { noSsr: true });
  const { name, hours, none, onChange } = props;
  const remove = t('app.calendars.removeHours');
  const add = t('app.calendars.addHours');
  const button = (
    <AddHours
      key="add"
      variant="text"
      startIcon={<AddOutlined />}
      {...(hours.length === 0 ? { 'data-words': '' } : { title: add })}
      sx={{ gridRow: { sm: Math.max(hours.length, 1) } }}
      onClick={() => onChange((current) => [...current, intervalOf(NINE_TO_FIVE)])}
    >
      <span className="words">{add}</span>
    </AddHours>
  );
  return (
    <Hours>
      {phone && button}
      {hours.length === 0 && none && (
        <Typography
          key="none"
          component="p"
          variant="body2"
          sx={{ placeSelf: 'center start', color: 'text.secondary' }}
        >
          {none}
        </Typography>
      )}
      {hours.map((interval, position) => (
        <HoursLine key={interval.id}>
          {(['start', 'end'] as const).map((side) => (
            <TimeField
              key={side}
              name={`${name}.${position}.${side}`}
              label={t(`app.calendars.${side}`)}
              required
              value={interval[side]}
              onChange={(value) =>
                onChange((current) =>
                  current.map((item) => (item.id === interval.id ? { ...item, [side]: value } : item)),
                )
              }
            />
          ))}
          <IconButton
            aria-label={remove}
            title={remove}
            onClick={() => onChange((current) => current.filter((item) => item.id !== interval.id))}
            sx={{ color: 'text.secondary' }}
          >
            <CloseOutlined fontSize="small" />
          </IconButton>
        </HoursLine>
      ))}
      {!phone && button}
    </Hours>
  );
}
