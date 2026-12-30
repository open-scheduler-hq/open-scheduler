/**
 * A modal dialog: a title, the content, and a button that closes it, as Escape does. A click beside it closes nothing,
 * so a half-filled form isn't lost. It fills a phone's screen; elsewhere it begins at one height and grows downward:
 * what comes into it later (a preview, a refusal) moves nothing above it away from under the pointer. The focus starts
 * at the first field and goes back to what opened it. Bryntum's pickers inside the booking form float in the form's own
 * shadow root (docs/bryntum.md).
 *
 * A form in one is a `FormDialog` (form-dialog.tsx), whose buttons stay in view.
 */
import CloseOutlined from '@mui/icons-material/CloseOutlined';
import MuiDialog from '@mui/material/Dialog';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import { styled } from '@mui/material/styles';
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n/provider';
import { useNarrow } from '../shell/narrow';
import { TOUCH } from '../theme/theme';
import { Breakable } from './breakable';
import { FLOATING } from './floating';
import { firstControl, openerNow } from './focus';

/** Where a dialog begins, and the room it leaves under it. */
const TOP = 'clamp(32px, 8vh, 96px)';
const BELOW = '32px';

/** Its close button. */
const CLOSE = '.dialog-close';

/**
 * Moves the focus into the dialog, and back to what opened it at the end. A part of its own in the dialog: MUI puts the
 * dialog into the page only after its caller is drawn.
 */
function Focus(props: { paper: RefObject<HTMLElement | null>; before: HTMLElement | null; inPlace: boolean }) {
  const { paper, before, inPlace } = props;
  useEffect(() => {
    // A field with `autoFocus` has the focus already: then what opened the dialog is what had it before.
    const inside = paper.current?.contains(document.activeElement) ?? false;
    const opener = inside ? before : openerNow();
    const content = paper.current?.querySelector('.dialog-body');
    // The one whose place it takes had it on its close button: so has this one.
    const close = inPlace && before?.matches(CLOSE) ? paper.current?.querySelector<HTMLElement>(CLOSE) : null;
    if (!inside) (close ?? (content && firstControl(content)) ?? paper.current)?.focus();
    return () => {
      const under = [...document.querySelectorAll<HTMLElement>('.dialog [role="dialog"]')].at(-1);
      // With a dialog left, what stands behind that one, where MUI hides it, isn't the way back: Escape isn't heard
      // there. So it is for two that the address opened, when the page behind both had the focus.
      const behind = under && !under.contains(opener) && opener?.closest('[aria-hidden="true"]');
      // One that is hidden by then (an action in a menu that closed) takes no focus.
      if (opener?.isConnected && !behind) opener.focus();
      // It took it, or one that closed with it has given the focus back already.
      if (document.activeElement && document.activeElement !== document.body) return;
      // What opened it can be gone (an entry of a menu), and an address opened by itself had no such thing: then the
      // dialog under it has the focus, where Escape is heard, or the page.
      const body = under?.querySelector('.dialog-body');
      ((body && firstControl(body)) ?? under ?? document.querySelector<HTMLElement>('main h1'))?.focus();
    };
  }, [paper, before, inPlace]);
  return null;
}

/** What a dialog holds, scrolling under its title. */
export function DialogBody(props: { children: ReactNode; foot?: boolean }) {
  const narrow = useNarrow();
  return (
    <DialogContent
      className="dialog-body"
      sx={{
        // What is there for a screen reader alone scrolls with the rest, instead of making the dialog itself longer.
        position: 'relative',
        px: 3,
        // Filling a phone's screen it ends under the line an iPhone is swiped home with: its last button doesn't.
        pb: narrow && !props.foot ? 'calc(20px + env(safe-area-inset-bottom, 0px))' : 2.5,
        '&&': { pt: 0.5 },
        // A field that takes the focus shows its name, and what is said under it.
        scrollPaddingBlock: '32px',
      }}
    >
      {props.children}
    </DialogContent>
  );
}

/** Under what scrolls, always in view: the buttons. */
export const DialogFoot = styled('div')({
  flex: 'none',
  padding: '12px 24px calc(12px + env(safe-area-inset-bottom, 0px))',
  borderTop: '1px solid var(--mui-palette-divider)',
});

export function Dialog(props: {
  title: string;
  /** Asked to close: by Escape, or by its close button. */
  onClose(how: 'escape' | 'button'): void;
  children: ReactNode;
  /** `children` are its `DialogBody` and `DialogFoot` themselves, with what stands around both (a form). */
  parts?: boolean;
  className?: string;
  /** How wide it may get (theme's breakpoints); `sm`, 600 px, unless it holds more than a form. */
  maxWidth?: 'xs' | 'sm' | 'md' | 'lg';
  /** While it holds what this selector finds, it's a form's width after all (a part beside the form that hid itself). */
  narrowWith?: string;
  /** Another dialog over it takes its place: it is out of sight until that one has gone. */
  yields?: boolean;
  /** It takes the place of one that stood there while its content came: it is just there, without coming in again. */
  inPlace?: boolean;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const narrow = useNarrow();
  const paper = useRef<HTMLDivElement>(null);
  const [before] = useState(openerNow);

  return (
    <MuiDialog
      {...FLOATING}
      open
      {...(props.inPlace ? { transitionDuration: 0 } : {})}
      fullWidth
      maxWidth={props.maxWidth ?? 'sm'}
      fullScreen={narrow}
      onClose={(event: { defaultPrevented?: boolean; nativeEvent?: Event }, reason) => {
        // What is open inside it may have taken Escape for itself (Bryntum's pickers do), or it is a dialog of the
        // browser's own, which it closes (the elements' forms ask with one, in their shadow).
        if (reason !== 'escapeKeyDown' || event.defaultPrevented) return;
        if (event.nativeEvent?.composedPath().some((at) => at instanceof HTMLDialogElement && at.open)) return;
        props.onClose('escape');
      }}
      // The focus's way in and out is `Focus`.
      disableAutoFocus
      disableRestoreFocus
      aria-labelledby={titleId}
      className={props.className ? `dialog ${props.className}` : 'dialog'}
      // MUI hides from a screen reader what isn't on top.
      sx={props.yields ? { '&[aria-hidden="true"]': { visibility: 'hidden' } } : {}}
      slotProps={{
        container: { sx: { alignItems: 'flex-start' } },
        paper: {
          ref: paper,
          tabIndex: -1,
          sx: (theme) => ({
            '&:focus': { outline: 'none' },
            ...(narrow ? { borderRadius: 0 } : { mt: TOP, mb: BELOW, maxHeight: `calc(100% - ${TOP} - ${BELOW})` }),
            ...(props.narrowWith && !narrow
              ? { [`&:has(${props.narrowWith})`]: { maxWidth: theme.breakpoints.values.sm } }
              : {}),
          }),
        },
      }}
    >
      <DialogTitle id={titleId} component="h2" sx={{ px: 3, pr: 8, pt: 2, pb: 1.5, overflowWrap: 'anywhere' }}>
        <Breakable>{props.title}</Breakable>
      </DialogTitle>
      {props.parts ? props.children : <DialogBody>{props.children}</DialogBody>}
      {/* After the content: the keyboard comes to the first field before the way out. */}
      <IconButton
        className="dialog-close"
        aria-label={t('app.close')}
        onClick={() => props.onClose('button')}
        sx={{ position: 'absolute', top: 10, right: 12, color: 'text.secondary', [TOUCH]: { top: 5 } }}
      >
        <CloseOutlined fontSize="small" />
      </IconButton>
      <Focus paper={paper} before={before} inPlace={props.inPlace ?? false} />
    </MuiDialog>
  );
}
