/**
 * What stands around every page: in an organization the header, the navigation (a sidebar, on a phone a bar at the
 * bottom) and the page (M10 spec §2.4); on an account page the header; and outside both (signing in, an invitation, a
 * page that isn't there) a line with the switch between light and dark.
 */
import Box from '@mui/material/Box';
import GlobalStyles from '@mui/material/GlobalStyles';
import { styled } from '@mui/material/styles';
import type { ReactNode } from 'react';
import { Outlet } from 'react-router';
import { useClearFields } from './clear-field';
import { Header } from './header';
import { ModeSwitch } from './mode-switch';
import { useNarrow } from './narrow';
import { HEADER_HEIGHT, PHONE_BAR_HEIGHT, PhoneBar, Sidebar } from './sidebar';

/** At least as high as the window, the page taking what the bars leave: a phone's bar is at the bottom of any page. */
const Column = styled('div')({ display: 'flex', flexDirection: 'column', minHeight: '100dvh' });

const Beside = styled('div')({ display: 'flex', flex: '1 0 auto', alignItems: 'flex-start' });

/**
 * What takes the focus on the page, or is scrolled to, keeps clear of the bars over the window's edges. A margin of the
 * page's own parts, not a padding of the window: that would count for the bars' buttons too, and the page would move
 * whenever one of them takes the focus. The phone's bar may take two lines of names: a line more.
 */
const CLEAR = 8;
const clearOfBars = (narrow: boolean) => ({
  'main :is(a, button, input, select, textarea, h1, h2, h3, [tabindex], [id])': {
    scrollMarginTop: HEADER_HEIGHT + CLEAR,
    scrollMarginBottom: narrow ? `calc(${PHONE_BAR_HEIGHT + 14 + CLEAR}px + env(safe-area-inset-bottom, 0px))` : CLEAR,
  },
});

export function OrganizationFrame(props: { organization: string }) {
  const narrow = useNarrow();
  useClearFields();
  return (
    <Column>
      <GlobalStyles styles={clearOfBars(narrow)} />
      <Header organization={props.organization} products />
      <Beside>
        {!narrow && <Sidebar />}
        {/* A page never grows past its column. */}
        <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
          <Outlet />
        </Box>
      </Beside>
      {narrow && <PhoneBar />}
    </Column>
  );
}

export function AccountFrame(props: { organization: string | null; children: ReactNode }) {
  useClearFields();
  return (
    <Column>
      <GlobalStyles styles={clearOfBars(false)} />
      <Header organization={props.organization} />
      <div>{props.children}</div>
    </Column>
  );
}

/** Around the routes below it, or around `children`. */
export function OutsideFrame(props: { children?: ReactNode }) {
  return (
    <>
      <Box
        component="header"
        sx={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', minHeight: 56, px: { xs: 1, sm: 2 } }}
      >
        <ModeSwitch />
      </Box>
      {props.children ?? <Outlet />}
    </>
  );
}
