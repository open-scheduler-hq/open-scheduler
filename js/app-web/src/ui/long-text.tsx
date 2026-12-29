/**
 * A text somebody wrote, its lines as they wrote them: a long one is folded to its first few, so that what one comes for
 * under it is on a phone's first screen, with "Show more" where there is more. All of it is in the page all the time:
 * what reads a page out reads it whole.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/provider';

const LINES = 4;

const CLAMPED = {
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: LINES,
  overflow: 'hidden',
} as const;

export function LongText(props: { children: string }) {
  const { t } = useI18n();
  const id = useId();
  const text = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  /** Whether the first lines leave some of it out; as it was while it's unfolded, when nothing is left out. */
  const [long, setLong] = useState(false);
  const look = useCallback(() => {
    if (!open && text.current) setLong(text.current.scrollHeight > text.current.clientHeight);
  }, [open]);
  // After every drawing, before it is seen, for another text; and whenever its width changes.
  useLayoutEffect(look);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined' || !text.current) return;
    const sizes = new ResizeObserver(look);
    sizes.observe(text.current);
    return () => sizes.disconnect();
  }, [look]);
  // A font that arrives after the first drawing can make a folded text longer, which leaves its own size as it is.
  useEffect(() => {
    const { fonts } = document;
    fonts?.addEventListener('loadingdone', look);
    return () => fonts?.removeEventListener('loadingdone', look);
  }, [look]);
  return (
    <Box>
      <Typography
        ref={text}
        id={id}
        sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere', ...(open ? {} : CLAMPED) }}
      >
        {props.children}
      </Typography>
      {long && (
        <Button
          size="small"
          variant="text"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          sx={{ mt: 0.5, ml: -1.25 }}
        >
          {t(open ? 'app.showLess' : 'app.showMore')}
        </Button>
      )}
    </Box>
  );
}
