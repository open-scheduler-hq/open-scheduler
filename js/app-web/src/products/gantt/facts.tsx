/**
 * What a plan says of itself beside its name: its dates, how much is done, and what its own numbers come to. It stays
 * one line beside the main button: what doesn't fit is behind a "+2" at its end that opens it. On a phone it has a line of its own
 * under the button, as long as the screen is wide.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Popover from '@mui/material/Popover';
import { useLayoutEffect, useRef, useState } from 'react';
import { TOUCH } from '../../theme/theme';
import { FLOATING } from '../../ui/floating';
import { useToolsUnder } from '../../ui/plan-page';
import type { Words } from './words';

const BETWEEN = ' · ';

/** Room for the "+2" behind the facts, and for "Saving…", which comes and goes and moves nothing. */
const MORE = 44;
const SAVING = 76;

/** A button as high as the line: it mustn't make the title's line higher. For a finger it reaches over its edges. */
const IN_LINE = {
  ...{ px: 0.5, py: 0, minWidth: 0, minHeight: 0, height: 24, font: 'inherit' },
  [TOUCH]: { minHeight: 44, my: '-10px' },
} as const;

/**
 * How many facts show in `room` pixels, if each ends at `ends` pixels from the line's beginning: all of them, or as
 * many as leave the "+2" its place. The first always does, cut if it must be.
 */
export function fitting(ends: readonly number[], room: number): number {
  const last = ends.at(-1) ?? 0;
  if (last <= room) return ends.length;
  return Math.max(1, ends.filter((end) => end <= room - MORE).length);
}

/** Where each of `facts` ends in `node`, which has them all in one text. */
function endsOf(node: Node, facts: readonly string[]): number[] {
  const range = document.createRange();
  let at = 0;
  return facts.map((fact, n) => {
    at += fact.length + (n > 0 ? BETWEEN.length : 0);
    range.setStart(node, 0);
    range.setEnd(node, at);
    return range.getBoundingClientRect().width;
  });
}

export function Facts(props: {
  words: Words;
  facts: readonly string[];
  /** A last one that leads somewhere, such as how many are parked: it's always in sight. */
  leads?: { label: string; run(): void } | undefined;
  saving: string | false;
}) {
  const { facts } = props;
  const { t } = props.words;
  const under = useToolsUnder();
  const all = facts.join(BETWEEN);
  const line = useRef<HTMLSpanElement>(null);
  const shown = useRef<HTMLSpanElement>(null);
  const [room, setRoom] = useState(0);
  const last = useRef<HTMLSpanElement>(null);
  const [taken, setTaken] = useState(0);
  const label = props.leads?.label;
  // biome-ignore lint/correctness/useExhaustiveDependencies: as wide as what it says.
  useLayoutEffect(() => setTaken(last.current?.offsetWidth ?? 0), [label]);
  /** Measured while all of them stand there, once for each text. */
  const [measured, setMeasured] = useState<{ all: string; ends: number[] } | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const box = line.current;
    if (!box) return;
    setRoom(box.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setRoom(box.clientWidth));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  const known = measured?.all === all;
  useLayoutEffect(() => {
    const text = shown.current?.firstChild;
    if (known || room === 0 || !text) return;
    setMeasured({ all, ends: endsOf(text, facts) });
  }, [known, room, all, facts]);

  const count = known && measured ? fitting(measured.ends, room - taken - (under ? 0 : SAVING)) : facts.length;
  const rest = facts.slice(count);
  return (
    <Box
      component="span"
      ref={line}
      // As wide as its place, which it never makes wider: that is what the facts have to fit into.
      sx={{ display: 'flex', alignItems: 'center', width: 0, minWidth: '100%', whiteSpace: 'nowrap' }}
    >
      <Box
        component="span"
        ref={shown}
        sx={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}
      >
        {facts.slice(0, count).join(BETWEEN)}
      </Box>
      {/* Before the button for the rest: "+1 · 2 tasks parked" would read as a sum. */}
      {props.leads && (
        <Box component="span" ref={last} sx={{ flex: 'none', whiteSpace: 'pre' }}>
          {BETWEEN}
          <Button variant="text" onClick={props.leads.run} sx={{ ...IN_LINE, ml: -0.5 }}>
            {label}
          </Button>
        </Box>
      )}
      {rest.length > 0 && (
        <Button
          variant="text"
          color="inherit"
          aria-haspopup="dialog"
          aria-expanded={anchor !== null}
          aria-label={t('app.gantt.plan.moreFacts', { count: rest.length })}
          onClick={(event) => setAnchor(event.currentTarget)}
          sx={{ ...IN_LINE, flex: 'none', ml: 0.5, px: 0.75 }}
        >
          +{rest.length}
        </Button>
      )}
      {props.saving && (
        <Box
          component="span"
          sx={{ flex: '0 1000 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'pre' }}
        >
          {BETWEEN}
          {props.saving}
        </Box>
      )}
      <Popover
        {...FLOATING}
        open={anchor !== null && rest.length > 0}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{
          paper: {
            role: 'dialog',
            'aria-label': t('app.gantt.plan.moreFacts', { count: rest.length }),
            sx: { mt: 0.5, px: 2, py: 1.5, maxWidth: 'min(360px, 100% - 32px)' },
          },
        }}
      >
        <Box
          component="ul"
          sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.75, overflowWrap: 'anywhere' }}
        >
          {rest.map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </Box>
      </Popover>
    </Box>
  );
}
