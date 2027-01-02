/**
 * What stands around every page: for the signed in the header, the navigation of the organization they are in (a
 * sidebar, on a phone a bar at the bottom) and the page (M10 spec §2.4), the account's pages too; without an
 * organization the header alone; and outside both (signing in, an invitation, a page that isn't there) a line with the
 * switch between light and dark.
 */
import Box from '@mui/material/Box';
import { styled } from '@mui/material/styles';
import type { ReactNode } from 'react';
import { Outlet } from 'react-router';
import { PluginsNotice } from '../plugins/failed';
import { useShell } from '../products/shell-data';
import { useClearFields } from './clear-field';
import { Header } from './header';
import { HEADER_HEIGHT, PHONE_BAR_HEIGHT, SECOND_LINE } from './heights';
import { ModeSwitch } from './mode-switch';
import { useNarrow } from './narrow';
import { PhoneBar, Sidebar } from './sidebar';

/** At least as high as the window, the page taking what the bars leave: a phone's bar is at the bottom of any page. */
const Column = styled('div')({ display: 'flex', flexDirection: 'column', minHeight: '100dvh' });

const Beside = styled('div')({ display: 'flex', flex: '1 0 auto', alignItems: 'flex-start' });

/**
 * What takes the focus between the bars, on the page or in the line of sections over it, or is scrolled to, keeps clear
 * of them. A margin of the parts themselves, not a padding of the window: that would count for the bars' buttons too,
 * and the page would move whenever one of them takes the focus. The phone's bar may take two lines of names: a line
 * more.
 */
const CLEAR = 8;
const STOPS =
  'a, button, input, select, textarea, summary, nav, h1, h2, h3, [tabindex], [id], os-timeline, os-calendar, os-list';
const clearOfBars = (narrow: boolean) => ({
  [`& :is(${STOPS})`]: {
    // And of what a page keeps under the header while it scrolls, as high as that says it is.
    scrollMarginTop: `calc(${HEADER_HEIGHT + CLEAR}px + var(--app-over, 0px))`,
    scrollMarginBottom: narrow
      ? `calc(${PHONE_BAR_HEIGHT + SECOND_LINE + CLEAR}px + env(safe-area-inset-bottom, 0px))`
      : CLEAR,
  },
});

/**
 * Around the pages of the signed in. The navigation comes and goes with the shell's data; the page stays the same one,
 * with what it shows.
 */
export function SignedInFrame(props: { organization: string | null }) {
  const { organization } = props;
  const inOrganization = useShell() !== null;
  const narrow = useNarrow();
  useClearFields();
  return (
    <Column>
      <Header key={organization} organization={organization} />
      <Beside>
        {inOrganization && !narrow && <Sidebar />}
        {/* A page never grows past its column. */}
        <Box sx={{ flex: '1 1 0', minWidth: 0, ...clearOfBars(inOrganization && narrow) }}>
          {organization !== null && <PluginsNotice key={organization} organization={organization} />}
          <Outlet />
        </Box>
      </Beside>
      {inOrganization && narrow && <PhoneBar />}
    </Column>
  );
}

/** Around the routes below it, or around `children`. */
export function OutsideFrame(props: { children?: ReactNode }) {
  useClearFields();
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
