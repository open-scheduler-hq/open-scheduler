/**
 * What was done last, with "Undo" beside it: the one place for every sentence of a plan that offers it (deleted,
 * parked, copied, a marked period), on the page and in a dialog. An undo takes back the account's last change, whatever
 * that was, so the button is there only as long as it takes back just this (`ownLast`): once anything else has changed
 * the plan, from another tab too, the sentence stays without it, and the plan's own "Undo" is the one for the rest.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import {
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { HEADER_HEIGHT } from '../../shell/heights';
import { Notice } from '../../ui/notice';
import type { PlanState } from './plan-store';
import type { Words } from './words';

/** What was done, with "Undo" where there is something to take back. */
export interface Said {
  text: string;
  undo: boolean;
}

export function Done(props: {
  words: Words;
  state: PlanState;
  /** Whether the reader may change the plan now. */
  edits: boolean;
  said: Said;
  onUndo(): void;
  ref?: Ref<HTMLElement>;
}) {
  const { said, state, edits, words } = props;
  const box = useRef<HTMLElement>(null);
  useImperativeHandle(props.ref, () => box.current as HTMLElement);
  return (
    // It may stay in sight over a list: one line also on a German phone, where "Rückgängig" would go under the text.
    <Box ref={box} tabIndex={-1} sx={{ '&& .MuiAlert-message': { flexBasis: '9rem' } }}>
      <Notice
        kind="info"
        role="status"
        action={
          said.undo &&
          edits &&
          state.ownLast && <TakeBack label={words.t('app.gantt.plan.undo')} onClick={props.onUndo} instead={box} />
        }
      >
        {said.text}
      </Notice>
    </Box>
  );
}

/** When it goes, whoever was on it is on `instead`, and not at the page's top. */
function TakeBack(props: { label: string; onClick(): void; instead: RefObject<HTMLElement | null> }) {
  const { instead } = props;
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const own = button.current;
    return () => {
      if (own && document.activeElement === own) instead.current?.focus({ preventScroll: true });
    };
  }, [instead]);
  return (
    <Button ref={button} size="small" variant="text" onClick={props.onClick}>
      {props.label}
    </Button>
  );
}

/** With less height than this, a page zoomed to 400% say, there is no room for a sentence that stays. */
const TALL = '@media (min-height: 480px)';

/**
 * A long page under what was done: `sentence` stays in sight, under the header, while the page scrolls, and what takes
 * the focus or is scrolled to stays clear of it (`--app-over`, which `shell/frame.tsx` counts in).
 */
export function UnderDone(props: { sentence: ReactNode; children: ReactNode }) {
  const [height, setHeight] = useState(0);
  const measured = useCallback((box: HTMLElement | null) => {
    if (!box || typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(() => setHeight(box.offsetHeight));
    sizes.observe(box);
    return () => {
      sizes.disconnect();
      setHeight(0);
    };
  }, []);
  return (
    <Box sx={{ [TALL]: { '--app-over': `${height}px` } }}>
      {props.sentence && (
        <Box
          ref={measured}
          sx={{
            mt: -1,
            pt: 1,
            pb: 1.5,
            backgroundColor: 'background.default',
            [TALL]: { position: 'sticky', top: HEADER_HEIGHT, zIndex: 3 },
          }}
        >
          {props.sentence}
        </Box>
      )}
      {props.children}
    </Box>
  );
}
