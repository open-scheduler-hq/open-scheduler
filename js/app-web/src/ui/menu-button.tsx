/**
 * A button that opens a menu (the organization's switcher, a row's "More"). MUI moves the focus into the menu and back;
 * a link in it that goes elsewhere closes it. `children` gets `close`, for an entry that acts instead.
 */
import UnfoldMoreOutlined from '@mui/icons-material/UnfoldMoreOutlined';
import Button from '@mui/material/Button';
import Menu from '@mui/material/Menu';
import { type ReactNode, useId, useState } from 'react';
import { useOnNavigation } from '../routing/on-navigation';
import { FLOATING } from './floating';

export function MenuButton(props: {
  label: ReactNode;
  /** Its name, when the label shows less (an icon, a picture, a name without what it is). */
  ariaLabel?: string;
  /** Before the label. */
  icon?: ReactNode;
  /** Only the label, without an edge and the sign of a menu (a person's picture, three dots). */
  bare?: boolean;
  disabled?: boolean;
  children(close: () => void): ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const id = useId();
  const close = () => setAnchor(null);
  useOnNavigation(close);
  const open = anchor !== null;
  return (
    <>
      <Button
        id={`${id}-button`}
        variant={props.bare ? 'text' : 'outlined'}
        aria-label={props.ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={props.disabled ?? false}
        startIcon={props.icon}
        endIcon={props.bare ? undefined : <UnfoldMoreOutlined sx={{ color: 'text.secondary' }} />}
        onClick={(event) => setAnchor(event.currentTarget)}
        sx={{ minWidth: 0, ...(props.bare ? { px: 0.75 } : {}) }}
      >
        {props.label}
      </Button>
      <Menu
        {...FLOATING}
        id={id}
        open={open}
        anchorEl={anchor}
        onClose={close}
        slotProps={{ list: { 'aria-labelledby': `${id}-button` }, paper: { sx: { minWidth: 232, maxWidth: 360 } } }}
      >
        {props.children(close)}
      </Menu>
    </>
  );
}
