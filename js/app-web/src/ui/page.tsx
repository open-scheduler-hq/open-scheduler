/**
 * A page: its title in the tab (or `documentTitle`, when the tab should say more than the heading), and its main
 * heading, which gets the focus after a navigation.
 */
import { type ReactNode, useEffect, useRef } from 'react';
import { useSession } from '../session/session';

export function Page(props: { title: string; documentTitle?: string; children?: ReactNode; className?: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const { status } = useSession();
  const tab = props.documentTitle ?? props.title;
  useEffect(() => {
    document.title = `${tab} · ${status.instance_name}`;
  }, [tab, status.instance_name]);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <main className={props.className ? `page ${props.className}` : 'page'}>
      <h1 ref={heading} tabIndex={-1}>
        {props.title}
      </h1>
      {props.children}
    </main>
  );
}
