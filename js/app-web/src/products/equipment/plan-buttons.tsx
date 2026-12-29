/**
 * "Export CSV" and "Subscribe" (plan-actions.ts) beside the title of Equipment's pages with a plan (M10 spec §6.3).
 * They are in one menu where side by side they would take a line from the plan: on a phone, and in a window just wide
 * enough for the title, what narrows the plan and the buttons to share one line, which German fills first.
 */
import MoreHorizOutlined from '@mui/icons-material/MoreHorizOutlined';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import type { Theme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';
import { flushSync } from 'react-dom';
import { useI18n } from '../../i18n/provider';
import { useNarrow } from '../../shell/narrow';
import { MenuButton } from '../../ui/menu-button';
import { ONE_LINE } from '../../ui/plan-page';
import type { PlanButton } from './plan-actions';

/** From this width on, in px, that line has room for them in every language. */
const ROOM = 1440;

export function PlanButtons({ buttons }: { buttons: readonly PlanButton[] }) {
  const { t } = useI18n();
  const narrow = useNarrow();
  const short = useMediaQuery((theme: Theme) => theme.breakpoints.between(ONE_LINE, ROOM), { noSsr: true });
  if (buttons.length === 0) return null;
  if (!narrow && !short) {
    return buttons.map(({ id, text, run }) => (
      <Button key={id} onClick={run}>
        {text}
      </Button>
    ));
  }
  return (
    <MenuButton look="icon" label={<MoreHorizOutlined />} ariaLabel={t('app.equipment.plan.menu')}>
      {(close) =>
        buttons.map(({ id, text, run }) => (
          <MenuItem
            key={id}
            onClick={() => {
              // First the menu gives the focus back to its button: a dialog that opens then has it, and returns it there.
              flushSync(close);
              run();
            }}
          >
            {text}
          </MenuItem>
        ))
      }
    </MenuButton>
  );
}
