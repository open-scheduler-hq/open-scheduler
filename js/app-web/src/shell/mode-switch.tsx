/**
 * The switch between light, dark and auto, on every page (M11 spec §3): a small button at the top right that shows the
 * choice made, with a menu of the three. On a phone the header has no room for it: the person's menu has the three.
 */
import BrightnessAutoOutlined from '@mui/icons-material/BrightnessAutoOutlined';
import CheckOutlined from '@mui/icons-material/CheckOutlined';
import DarkModeOutlined from '@mui/icons-material/DarkModeOutlined';
import LightModeOutlined from '@mui/icons-material/LightModeOutlined';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import MenuItem from '@mui/material/MenuItem';
import { useI18n } from '../i18n/provider';
import { type Mode, useMode } from '../theme/mode';
import { MenuButton } from '../ui/menu-button';

const CHOICES = [
  { mode: 'light', label: 'app.mode.light', Icon: LightModeOutlined },
  { mode: 'dark', label: 'app.mode.dark', Icon: DarkModeOutlined },
  { mode: 'system', label: 'app.mode.system', Icon: BrightnessAutoOutlined },
] as const satisfies readonly { mode: Mode; label: string; Icon: typeof LightModeOutlined }[];

/** The three choices, as entries of a menu; `onChosen` after one is taken. */
export function ModeItems(props: { onChosen(): void }) {
  const { t } = useI18n();
  const { mode, setMode } = useMode();
  return CHOICES.map((choice) => (
    <MenuItem
      key={choice.mode}
      role="menuitemradio"
      aria-checked={choice.mode === mode}
      selected={choice.mode === mode}
      onClick={() => {
        setMode(choice.mode);
        props.onChosen();
      }}
    >
      <ListItemIcon>
        <choice.Icon fontSize="small" />
      </ListItemIcon>
      <ListItemText primary={t(choice.label)} />
      {choice.mode === mode && <CheckOutlined fontSize="small" color="primary" />}
    </MenuItem>
  ));
}

export function ModeSwitch() {
  const { t } = useI18n();
  const { mode } = useMode();
  const current = CHOICES.find((choice) => choice.mode === mode) ?? CHOICES[2];
  return (
    <MenuButton
      look="icon"
      ariaLabel={`${t('app.mode.label')}: ${t(current.label)}`}
      label={<current.Icon fontSize="small" />}
    >
      {(close) => <ModeItems onChosen={close} />}
    </MenuButton>
  );
}
