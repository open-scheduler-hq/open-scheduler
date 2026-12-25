/**
 * A page: its title in the tab (or `documentTitle`, when the tab should say more than the heading), and its main
 * heading, which gets the focus after a navigation. `subtitle` stands under the heading, `actions` (the page's main
 * button) beside it, under it on a phone.
 */
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { type ReactNode, useEffect, useRef } from 'react';
import { useSession } from '../session/session';
import { inFloating } from './floating';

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

const PageActions = styled('div')({ display: 'flex', flexWrap: 'wrap', gap: 8 });

export function Page(props: {
  title: string;
  documentTitle?: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const { status } = useSession();
  const tab = props.documentTitle ?? props.title;
  useEffect(() => {
    document.title = `${tab} · ${status.instance_name}`;
  }, [tab, status.instance_name]);
  useEffect(() => {
    // A menu or dialog opened while the page was still loading keeps the focus.
    if (document.activeElement && inFloating(document.activeElement)) return;
    heading.current?.focus();
  }, []);
  return (
    <main className={props.className ? `page ${props.className}` : 'page'}>
      <Head>
        <div>
          {/* A name or an address may have no space to break at: it breaks anywhere rather than widen a phone's page. */}
          <Typography
            variant="h1"
            ref={heading}
            tabIndex={-1}
            sx={{ overflowWrap: 'anywhere', '&:focus': { outline: 'none' } }}
          >
            {props.title}
          </Typography>
          {props.subtitle && (
            <Typography component="div" sx={{ color: 'text.secondary', mt: 0.5, maxWidth: '44rem' }}>
              {props.subtitle}
            </Typography>
          )}
        </div>
        {props.actions && <PageActions>{props.actions}</PageActions>}
      </Head>
      {props.children}
    </main>
  );
}
