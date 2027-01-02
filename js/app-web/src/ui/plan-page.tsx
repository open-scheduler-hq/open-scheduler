/**
 * What a page that shows a timeline or a calendar is made of (`Page`'s `plan`): it gives them the window. The title,
 * what narrows the plan and the buttons share one line, and the plan takes all the height that is left, whatever stands
 * above it, so that its rows scroll and not the page.
 */
import Card from '@mui/material/Card';
import { type SxProps, styled, type Theme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';
import { createContext, type ReactNode, useContext } from 'react';
import { createPortal } from 'react-dom';
import { HEADER_HEIGHT, PHONE_BAR_HEIGHT, SECOND_LINE } from '../shell/heights';

/** The page's space above and below, in pixels; on a phone a bar follows, which may be higher by a line of names. */
export const EDGES = { top: 12, bottom: 16, phoneBottom: 4 };
const PHONE = HEADER_HEIGHT + PHONE_BAR_HEIGHT + 1 + SECOND_LINE + EDGES.top + EDGES.phoneBottom;

/** The first windowful of the page: the head, what the page has to say, and the plan. */
export const Fold = styled('div')(({ theme }) => ({
  display: 'flex',
  flexDirection: 'column',
  minHeight: `calc(100dvh - ${HEADER_HEIGHT + EDGES.top + EDGES.bottom}px)`,
  // What the page has to say takes little from the plan.
  '& .MuiAlert-root': { paddingBlock: 2 },
  '& .MuiAlert-message': { paddingBlock: 4 },
  [theme.breakpoints.down('sm')]: { minHeight: `calc(100dvh - ${PHONE}px - env(safe-area-inset-bottom, 0px))` },
}));

/**
 * From 1200 px on, the title, the tools and the buttons have one line. In `em`, the size of the browser's text: at 200%
 * that line needs a window twice as wide, and in a narrower one the tools would lie under the buttons.
 */
const LINE = 75;
export const ONE_LINE = `@media (min-width: ${LINE}em)`;
const NO_LINE = `@media (max-width: ${LINE - 0.01}em)`;
/** The narrowest phones: what stands side by side on the others is cut there, or takes a row more. */
export const NARROWEST = '(max-width: 359.95px)';
/** From 1440 px on, that line has room for every button in every language; before, they are in a menu. */
const ROOM = 90;
const FULL_LINE = `@media (min-width: ${LINE}em) and (max-width: ${ROOM - 0.01}em)`;

/** Whether the tools have a line of their own, under the title and the buttons. */
export const useToolsUnder = () => useMediaQuery(NO_LINE, { noSsr: true });

/** Whether the one line has room for every button. */
export const useRoomyLine = () => useMediaQuery(`@media (min-width: ${ROOM}em)`, { noSsr: true });

/** Whether the one line is just long enough for what must be in it. */
export const useFullLine = () => useMediaQuery(FULL_LINE, { noSsr: true });

/**
 * The line: the title, the tools, the buttons at its end. In a window without the room for it the tools have a line of
 * their own under the two.
 */
export const PlanHead = styled('div')({
  display: 'grid',
  gridTemplateColumns: 'fit-content(24rem) minmax(0, 1fr) auto',
  alignItems: 'center',
  columnGap: 20,
  marginBottom: 12,
  '& > [data-page-actions]': { gridColumn: 3 },
  [NO_LINE]: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px 12px',
    '& > :first-of-type': { flex: '1 1 auto', minWidth: 0 },
  },
});

/** A field's name beside it instead of above: one line. */
const INLINE = { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 } as const;

/** Between the title and the buttons: what narrows the plan, who is off, and a hint in what room is left. */
export const Tools = styled('div')(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px 16px',
  minWidth: 0,
  '& .field > .MuiInputLabel-root': { flex: 'none', marginBottom: 0 },
  '& > * > .field': { ...INLINE, flex: '0 1 auto', width: 'auto' },
  // As wide as what is chosen: a room's name may be long.
  '& > * > .field > .MuiInputBase-root': { flex: '0 1 auto', width: 'auto', minWidth: '13rem', maxWidth: '18rem' },
  '& .book-it': { flex: '1 1 24rem', minWidth: 0, marginBottom: 0 },
  '& .book-it .field': INLINE,
  '& .book-it .field > .MuiInputBase-root': { flex: '1 1 0' },
  // Nothing in it: no line of its own.
  '&:not(:has(> :not(:empty)))': { display: 'none' },
  [NO_LINE]: { flex: '1 0 100%' },
  [theme.breakpoints.down('sm')]: {
    '& > * > .field': { ...INLINE, flex: '1 1 100%' },
    '& > * > .field > .MuiInputBase-root': { flex: '1 1 0', minWidth: 0, maxWidth: 'none' },
  },
}));

/** How to use the plan takes the line's free room; it goes under the rest where there is none. */
export const FREE_ROOM = { flex: '1 1 14rem' } as const;

/** The places of a page that what is on it can fill: beside the title, among its buttons, and below the plan. */
export type Place = 'tools' | 'actions' | 'below';
export const Places = createContext<Readonly<Partial<Record<Place, HTMLElement | null>>>>({});

/** `children` at a place of the page around it, which knows them only once it has read what it is about. */
export function At(props: { place: Place; children: ReactNode }) {
  const place = useContext(Places)[props.place];
  return place ? createPortal(props.children, place) : null;
}

/** All the room that is left in the plan's frame. */
export const Room = styled('div')({
  position: 'relative',
  flex: '1 1 0',
  minHeight: '22rem',
  // By its edges: a height in per cent has nothing sure to be of in a box that grows.
  '& > :is(os-timeline, os-calendar, os-list, os-gantt)': {
    display: 'block',
    position: 'absolute',
    inset: 0,
    height: 'auto',
  },
});

/** The plan's frame, with the page's own bar over it, if it has one; `sx`: the plan's own properties (`--os-*`). */
export function Plan(props: { bar?: ReactNode; sx?: SxProps<Theme>; children: ReactNode }) {
  return (
    <Card sx={{ display: 'flex', flexDirection: 'column', flex: '1 0 auto', overflow: 'hidden' }}>
      {props.bar}
      <Room sx={props.sx ?? {}}>{props.children}</Room>
    </Card>
  );
}
