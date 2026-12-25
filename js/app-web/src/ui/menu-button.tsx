/**
 * A button that opens a menu (the organization's switcher, a row's "More"). MUI moves the focus into the menu and back;
 * a link in it that goes elsewhere closes it. `children` gets `close`, for an entry that acts instead, and for a link:
 * closed by its own press, the menu gives the focus back before the new page takes it.
 */
import ExpandMoreOutlined from '@mui/icons-material/ExpandMoreOutlined';
import UnfoldMoreOutlined from '@mui/icons-material/UnfoldMoreOutlined';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import type { PopoverActions } from '@mui/material/Popover';
import Tooltip from '@mui/material/Tooltip';
import { type MouseEvent, type ReactNode, useCallback, useId, useRef, useState } from 'react';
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
  /**
   * In the header: `quiet`, with the sign of a menu but no edge; `icon`, a picture alone, as wide as it's high, with
   * its name shown under the mouse.
   */
  look?: 'quiet' | 'icon';
  disabled?: boolean;
  children(close: () => void): ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const id = useId();
  const close = () => setAnchor(null);
  useOnNavigation(close);
  const open = anchor !== null;
  const menu = useRef<PopoverActions>(null);
  // An entry that asks first makes the menu larger: it finds its place anew, or the answers end up under the window.
  const placed = useCallback((paper: HTMLElement | null) => {
    if (!paper) return;
    const sizes = new ResizeObserver(() => menu.current?.updatePosition());
    sizes.observe(paper);
    return () => sizes.disconnect();
  }, []);
  // Up and down: one of several takes the place of what the button says. Down: what can be done, as in every list.
  const Sign = props.look === 'quiet' ? UnfoldMoreOutlined : ExpandMoreOutlined;
  const opens = {
    id: `${id}-button`,
    'aria-label': props.ariaLabel,
    'aria-haspopup': 'menu',
    'aria-expanded': open,
    'aria-controls': open ? id : undefined,
    disabled: props.disabled ?? false,
    onClick: (event: MouseEvent<HTMLElement>) => {
      // The menu gives the focus back to what had it: in Safari a pressed button has none by itself.
      event.currentTarget.focus();
      setAnchor(event.currentTarget);
    },
  } as const;
  return (
    <>
      {props.look === 'icon' ? (
        <Tooltip title={open ? '' : props.ariaLabel}>
          <IconButton {...opens} color="inherit" sx={{ flexShrink: 0 }}>
            {props.label}
          </IconButton>
        </Tooltip>
      ) : (
        <Button
          {...opens}
          variant={props.bare || props.look ? 'text' : 'outlined'}
          startIcon={props.icon}
          endIcon={props.bare ? undefined : <Sign sx={{ color: 'text.secondary' }} />}
          sx={{ minWidth: 0, ...(props.bare ? { px: 0.75 } : {}) }}
        >
          {props.label}
        </Button>
      )}
      <Menu
        {...FLOATING}
        id={id}
        action={menu}
        open={open}
        anchorEl={anchor}
        onClose={close}
        slotProps={{
          list: { 'aria-labelledby': `${id}-button` },
          paper: { ref: placed, sx: { minWidth: 232, maxWidth: 'min(360px, 100% - 32px)' } },
        }}
      >
        {props.children(close)}
      </Menu>
    </>
  );
}
