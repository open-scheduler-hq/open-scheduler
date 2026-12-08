/** A page: its title in the tab, and its main heading, which gets the focus after a navigation. */
import { type ReactNode, useEffect, useRef } from 'react';
import { useSession } from '../session/session';

export function Page(props: { title: string; children?: ReactNode; className?: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const { status } = useSession();
  useEffect(() => {
    document.title = `${props.title} · ${status.instance_name}`;
  }, [props.title, status.instance_name]);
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
