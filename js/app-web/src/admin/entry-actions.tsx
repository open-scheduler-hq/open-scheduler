/**
 * The actions of a tree's entry: a button that shows and hides them beside the entry, each a button of its own, which
 * Tab goes through. Not a menu: a move leaves them open for the next one, and the entry may stand elsewhere by then.
 * Escape, a click elsewhere, a navigation and an action that opens a dialog (`aria-haspopup="dialog"`) close them.
 */
import ExpandMoreOutlined from '@mui/icons-material/ExpandMoreOutlined';
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import { type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n/provider';
import { useOnNavigation } from '../routing/on-navigation';
import { inFloating } from '../ui/floating';

const Frame = styled('div')(({ theme }) => ({
  position: 'relative',
  [theme.breakpoints.down('sm')]: { display: 'grid', justifyItems: 'end', marginInlineStart: 'auto' },
}));

const Panel = styled('div')(({ theme }) => ({
  position: 'absolute',
  insetInlineEnd: 0,
  zIndex: 10,
  display: 'grid',
  gap: 2,
  minWidth: '14rem',
  marginTop: 6,
  padding: 5,
  borderRadius: 10,
  backgroundColor: theme.vars?.palette.background.paper ?? theme.palette.background.paper,
  boxShadow: theme.shadows[8],
  '&[hidden]': { display: 'none' },
  // Without edges, also one that is off.
  '& > button, & > button:disabled': { justifyContent: 'flex-start', border: 0 },
  // On a phone they push what is below them down, rather than lie over it.
  [theme.breakpoints.down('sm')]: {
    position: 'static',
    boxShadow: 'none',
    border: `1px solid ${theme.vars?.palette.divider ?? theme.palette.divider}`,
  },
}));

export function EntryActions(props: {
  /** The entry's name, for the button's label. */
  name: string;
  /** Whether they start open (an entry moved elsewhere in the tree is drawn anew). */
  open?: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(props.open ?? false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useOnNavigation(() => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    // Read before the click changes anything: a button it replaces (a question asked in place) has left the page by
    // the time the click gets to the document, but was in the panel.
    const click = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target && (root.current?.contains(target) || inFloating(target))) return;
      setOpen(false);
    };
    document.addEventListener('keydown', key);
    document.addEventListener('click', click, true);
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('click', click, true);
    };
  }, [open]);

  /** A dialog opens over the page: they aren't left open behind it, and it gives the focus back to their button. */
  const pressed = (event: ReactMouseEvent) => {
    if (!(event.target instanceof Element) || !event.target.closest('[aria-haspopup="dialog"]')) return;
    setOpen(false);
    button.current?.focus();
  };

  return (
    <Frame ref={root}>
      <Button
        ref={button}
        size="small"
        aria-expanded={open}
        aria-controls={id}
        aria-label={t('app.admin.actionsFor', { name: props.name })}
        data-actions=""
        endIcon={<ExpandMoreOutlined sx={{ color: 'text.secondary' }} />}
        onClick={() => setOpen((value) => !value)}
      >
        {t('app.admin.actions')}
      </Button>
      <Panel id={id} hidden={!open} onClick={pressed}>
        {props.children}
      </Panel>
    </Frame>
  );
}
