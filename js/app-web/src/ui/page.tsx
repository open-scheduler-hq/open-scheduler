/**
 * A page: its title in the tab (or `documentTitle`, when the tab should say more than the heading), and its main
 * heading, which gets the focus after a navigation. `subtitle` stands under the heading, `actions` (the page's main
 * button) beside it, under it on a phone. A page has the whole window, which on a wide one means more cards, rows and
 * columns beside each other and more days of a calendar; a form, a card of facts and running text stay readable by
 * themselves. A page that shows a timeline or a calendar is a `plan`: its head is one line, and the plan has the rest of
 * the window (plan-page.tsx). A page before signing in is a `card` in the middle of the window, which says whose
 * installation this is.
 */
import ArrowBackOutlined from '@mui/icons-material/ArrowBackOutlined';
import Box from '@mui/material/Box';
import GlobalStyles from '@mui/material/GlobalStyles';
import IconButton from '@mui/material/IconButton';
import { styled, type Theme } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useSessionLoading } from '../session/session';
import { Mark } from '../shell/icons';
import { Breakable } from './breakable';
import { Coloured } from './coloured';
import { inFloating } from './floating';
import { Hint } from './hint';
import { EDGES, Fold, FREE_ROOM, Places, PlanHead, Tools, useToolsUnder } from './plan-page';

const Head = styled('div')(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: 12,
  marginBottom: 20,
  [theme.breakpoints.down('sm')]: { marginBottom: 16 },
  '& > :first-of-type': { flex: '1 1 16rem', minWidth: 0 },
  // The QR sheet prints its labels alone, from the top of the paper on.
  '@media print': { 'body:has(.qr-sheet) &': { display: 'none' } },
}));

/** Where a page begins and ends; what stands over it (the checklist) has the same edges. */
export const pageEdges = (theme: Theme) => ({
  maxWidth: 'none',
  [theme.breakpoints.up('md')]: { paddingInline: 32 },
  [theme.breakpoints.up('xl')]: { paddingInline: 40 },
});

/** What holds a page: from the side bar on, so a title stays in its place from page to page, to the window's edge. */
export const Main = styled('main')(({ theme }) => ({
  margin: 0,
  padding: '20px 16px',
  [theme.breakpoints.down('sm')]: { padding: 12 },
  ...pageEdges(theme),
}));

const PlanMain = styled(Main)(({ theme }) => ({
  paddingBlock: `${EDGES.top}px ${EDGES.bottom}px`,
  [theme.breakpoints.down('sm')]: { paddingBlock: `${EDGES.top}px ${EDGES.phoneBottom}px` },
}));

/** What stands on the page before its title: a product's checklist, on its home page. */
export const PageTop = createContext<ReactNode>(null);

/**
 * Steps of a form, no wider than their lines are read well. In a window of 1440 px that is all the room beside the side
 * bar, so it ends where the title's buttons and the other pages do. A list isn't in one: it takes the page's width.
 */
export const Readable = styled('div')({ maxWidth: '71rem' });

/** One question at a time: a narrow card on the side bar's ground, its button as wide as its fields. */
const CardMain = styled(Main)(({ theme }) => ({
  width: 'calc(100% - 24px)',
  maxWidth: 416,
  margin: '34px auto',
  padding: 32,
  border: '1px solid var(--mui-palette-divider)',
  borderRadius: 14,
  backgroundColor: 'var(--mui-palette-background-paper)',
  [theme.breakpoints.down('sm')]: { marginBlock: '12px 24px', padding: 24 },
  '& form button[type="submit"]': { flex: '1 1 100%' },
  // A long German button takes two lines, rather than reaching out of the card.
  '& .MuiButton-root': { whiteSpace: 'normal' },
}));

/**
 * The window around a card, not the paper; `html` keeps the ground it has before the script has run. `html >` makes it
 * count for more than the baseline's own rule for `body`, whichever of the two is put into the page last.
 */
const cardGround = (
  <GlobalStyles
    styles={{
      '@media screen': {
        'html > body': {
          display: 'flow-root', // the card's margin stays inside, on this ground
          minHeight: '100dvh',
          backgroundColor: 'var(--mui-palette-background-side)',
        },
      },
    }}
  />
);

const CardBody = styled('div')({ display: 'grid', gap: 18, '& > p': { margin: 0 } });

const Brand = styled('div')({ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 22 });

const PageActions = styled('div')({ display: 'flex', flexWrap: 'wrap', gap: 8 });

export function Page(props: {
  title: string;
  /** A `plan`'s way back to the page it belongs to: an arrow before the title, which takes no line of its own. */
  back?: { to: string; label: string };
  /** The own colour of what the page is about (a project), before its name in the heading. */
  color?: string;
  documentTitle?: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  plan?: boolean;
  card?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Not known yet on the page that says the app couldn't start.
  const instance = useSessionLoading().status?.instance_name ?? 'Open Scheduler';
  const tab = props.documentTitle ?? props.title;
  useEffect(() => {
    document.title = `${tab} · ${instance}`;
  }, [tab, instance]);
  useEffect(() => {
    // A menu or dialog opened while the page was still loading keeps the focus.
    if (document.activeElement && inFloating(document.activeElement)) return;
    // This comes a moment after the page is drawn, on a slow machine: a control of it pressed by then keeps it too.
    // (Another address is another page, a `main` of its own that nobody has been in.)
    if (heading.current?.closest('main')?.contains(document.activeElement)) return;
    heading.current?.focus();
  }, []);
  const top = useContext(PageTop);
  // A name or an address may have no space to break at: it breaks anywhere rather than widen a phone's page.
  const name = <Breakable>{props.title}</Breakable>;
  const title = (
    <Typography
      variant="h1"
      ref={heading}
      tabIndex={-1}
      sx={{ overflowWrap: 'anywhere', '&:focus': { outline: 'none' } }}
    >
      {props.color ? <Coloured color={props.color}>{name}</Coloured> : name}
    </Typography>
  );
  if (props.plan) {
    return (
      <PlanMain className={props.className}>
        <PlanParts top={top} back={props.back} title={title} subtitle={props.subtitle} actions={props.actions}>
          {props.children}
        </PlanParts>
      </PlanMain>
    );
  }
  const Room = props.card ? CardMain : Main;
  return (
    <Room className={props.className}>
      {props.card && cardGround}
      {props.card && (
        <Brand>
          <Mark size={30} />
          <Box component="span" sx={{ minWidth: 0, fontSize: '1rem', fontWeight: 'bold', overflowWrap: 'anywhere' }}>
            {instance}
          </Box>
        </Brand>
      )}
      {top}
      <Head>
        <div>
          {title}
          {props.subtitle && (
            <Typography component="div" sx={{ color: 'text.secondary', mt: 0.5, maxWidth: '44rem' }}>
              {props.subtitle}
            </Typography>
          )}
        </div>
        {/* Marked for the browser test of every page (e2e's look.ts): the main button is the last one. */}
        {props.actions && <PageActions data-page-actions>{props.actions}</PageActions>}
      </Head>
      {props.card ? <CardBody>{props.children}</CardBody> : props.children}
    </Room>
  );
}

function PlanParts(props: {
  top: ReactNode;
  back: { to: string; label: string } | undefined;
  title: ReactNode;
  subtitle: ReactNode;
  actions: ReactNode;
  children: ReactNode;
}) {
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [below, setBelow] = useState<HTMLElement | null>(null);
  const places = useMemo(() => ({ tools, actions, below }), [tools, actions, below]);
  // In the order they are read in, for Tab too: under the buttons where the line has no room for both.
  const under = useToolsUnder();
  const toolsPart = (
    <Tools key="tools">
      <Slot ref={setTools} />
      {props.subtitle && <Hint sx={FREE_ROOM}>{props.subtitle}</Hint>}
    </Tools>
  );
  const actionsPart = (
    <PageActions key="actions" data-page-actions>
      {props.actions}
      <Slot ref={setActions} />
    </PageActions>
  );
  return (
    <Places.Provider value={places}>
      <Fold>
        {props.top}
        <PlanHead>
          {props.back ? (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              <IconButton
                component={Link}
                to={props.back.to}
                aria-label={props.back.label}
                title={props.back.label}
                sx={{ ml: -1, flexShrink: 0 }}
              >
                <ArrowBackOutlined fontSize="small" />
              </IconButton>
              {props.title}
            </Box>
          ) : (
            <div>{props.title}</div>
          )}
          {under ? [actionsPart, toolsPart] : [toolsPart, actionsPart]}
        </PlanHead>
        {props.children}
      </Fold>
      <div ref={setBelow} />
    </Places.Provider>
  );
}

/** Where the page's content puts something (`At`): itself no box, its parts stand among their neighbours. */
const Slot = styled('div')({ display: 'contents' });
