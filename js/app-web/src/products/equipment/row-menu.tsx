/**
 * An entry's actions in the Catalogue's tree, at any width: `primary` in view, the rest behind a button named for the
 * entry ("Actions for Lab"), which shows and hides them. Not a menu: a move leaves them open for the next one
 * (`open`, for an entry the tree drew anew after its move). Escape, a click elsewhere, a navigation, the focus going on
 * to the next entry and an action that opens a dialog (`close`) hide them; `close` gives the focus back to the button,
 * where the dialog finds it for its own end. (Side by side, a group's nine wrapped onto lines of their own.)
 */
import ExpandMoreOutlined from '@mui/icons-material/ExpandMoreOutlined';
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import { Children, isValidElement, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../../i18n/provider';
import { useOnNavigation } from '../../routing/on-navigation';

const Frame = styled('div')(({ theme }) => ({
  position: 'relative',
  display: 'flex',
  gap: 8,
  alignItems: 'center',
  marginInlineStart: 'auto',
  '& > button': { flex: 'none' },
  // On a phone they are the entry's own, which wraps: what opens has a line in the page under them, not over it.
  // The link asks for no width there, or a long text (German's) would send "Actions" to a line of its own: it takes
  // what "Actions" leaves, up to its text, and two lines when that is too little.
  [theme.breakpoints.down('sm')]: {
    display: 'contents',
    '& > a': {
      flex: '1 1 0',
      minWidth: 0,
      maxWidth: 'max-content',
      whiteSpace: 'normal',
      lineHeight: 1.25,
      textAlign: 'center',
    },
  },
}));

const Panel = styled('div')(({ theme }) => {
  const { palette } = theme.vars ?? theme;
  return {
    position: 'absolute',
    insetBlockStart: '100%',
    insetInlineEnd: 0,
    zIndex: 10,
    minWidth: '14rem',
    marginTop: 6,
    padding: 5,
    borderRadius: 10,
    backgroundColor: palette.background.paper,
    boxShadow: theme.shadows[8],
    '&[hidden]': { display: 'none' },
    '& ul': { display: 'grid', gap: 2, margin: 0, padding: 0, border: 0, listStyle: 'none' },
    // Without edges, also one that is off; a question asked in place keeps its two buttons as they are.
    '& li > button, & li > button:disabled, & li > a': { width: '100%', justifyContent: 'flex-start', border: 0 },
    [theme.breakpoints.down('sm')]: {
      position: 'static',
      flexBasis: '100%',
      minWidth: 0,
      marginTop: 0,
      boxShadow: 'none',
      border: `1px solid ${palette.divider}`,
    },
  };
});

export function RowMenu(props: {
  name: string;
  open?: boolean;
  primary?: ReactNode;
  children(close: () => void): ReactNode;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(props.open ?? false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useOnNavigation(() => setOpen(false));
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    // Read before the click changes anything: a button it replaces (a question asked in place) was still in it.
    const click = (event: MouseEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('keydown', key);
    document.addEventListener('click', click, true);
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('click', click, true);
    };
  }, [open]);

  return (
    <Frame
      ref={root}
      onBlur={(event) => {
        // Only when the focus goes somewhere else: Safari gives a pressed button none.
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
    >
      {props.primary}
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
      <Panel id={id} hidden={!open}>
        <ul>
          {Children.toArray(props.children(close)).map((item, index) => (
            <li key={isValidElement(item) && item.key !== null ? item.key : index}>{item}</li>
          ))}
        </ul>
      </Panel>
    </Frame>
  );
}
