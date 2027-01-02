/**
 * The bar over the plan on Equipment's pages with one (M10 spec §6.3), Rooms and All bookings, in place of the
 * calendar's and the timeline's own: Today, Back and Forward, the name of the period, and the views to switch to.
 */
import Box from '@mui/material/Box';
import { styled } from '@mui/material/styles';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import type { ReactNode } from 'react';
import { useI18n } from '../../i18n/provider';
import { Hint } from '../../ui/hint';
import { Bar, Moves } from '../../ui/plan-bar';
import { FREE_ROOM, NARROWEST, ONE_LINE } from '../../ui/plan-page';
import { movedBy, type PlanView, periodTitle } from './plan-times';

/** What the page has to say of the last booking, over the plan. */
export const Said = styled('div')({ display: 'grid', gap: 8, '&:not(:empty)': { marginBottom: 12 } });

export function PlanBar<View extends PlanView>(props: {
  views: readonly View[];
  view: View;
  /** The day shown, or one in the period shown. */
  date: string;
  today: string;
  /** The view and the day it is to show next, whichever changes. */
  onGo(next: { view?: View; date?: string }): void;
  /**
   * How to use the plan, for a page whose line at the top has no room left: between the period's name and the views,
   * under them where the bar is short. Not on a phone, where nobody draws.
   */
  hint?: string;
  /** After the views: what else the page switches. On a phone it stands beside the period's name. */
  children?: ReactNode;
}) {
  const { t, tag } = useI18n();
  const { view, date, onGo } = props;
  const narrowest = useMediaQuery(NARROWEST, { noSsr: true });
  return (
    <Bar>
      <Moves
        apart
        label={t('app.equipment.plan.period')}
        today={t('app.equipment.plan.today')}
        back={t('app.equipment.plan.back')}
        forward={t('app.equipment.plan.forward')}
        onToday={() => onGo({ date: props.today })}
        onStep={(by) => onGo({ date: movedBy(view, date, by, tag) })}
      />
      {/* On a phone there are two lines of controls, not three: two views have room beside the moves, and the title
          goes under them, with what the page switches; three have not, and the title is beside the moves. */}
      <Typography
        variant="h3"
        component="h2"
        aria-live="polite"
        sx={{
          // As wide for each day, so the hint after it stands still.
          flex: { xs: '1 1 8rem', sm: '1 1 12rem' },
          minWidth: 0,
          order: { xs: props.views.length > 2 ? 0 : 1, sm: 0 },
          fontSize: { xs: '0.875rem', sm: '1rem' },
          [`@media ${NARROWEST}`]: { flexBasis: '5.5rem' },
          ...(props.hint ? { [ONE_LINE]: { flex: '0 0 17rem' } } : {}),
        }}
      >
        {periodTitle(view, date, tag, narrowest)}
      </Typography>
      {props.hint && (
        <Box
          sx={{
            display: { xs: 'none', sm: 'flex' },
            flex: '1 0 100%',
            order: 3,
            minWidth: 0,
            [ONE_LINE]: { flex: '1 1 0', order: 0 },
          }}
        >
          <Hint sx={FREE_ROOM}>{props.hint}</Hint>
        </Box>
      )}
      <ToggleButtonGroup
        exclusive
        aria-label={t('app.equipment.plan.view')}
        value={view}
        // Pressing the view that shows leaves it there.
        onChange={(_, chosen: View | null) => onGo({ view: chosen ?? view })}
      >
        {props.views.map((item) => (
          <ToggleButton key={item} value={item}>
            {t(`app.equipment.plan.${item}`)}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      {props.children}
    </Bar>
  );
}
