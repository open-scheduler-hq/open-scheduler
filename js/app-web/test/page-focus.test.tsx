/** Where the focus goes when a page is drawn: to its heading, unless the reader is in the page already. */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useLayoutEffect, useRef } from 'react';
import { Link, Route, Routes } from 'react-router';
import { expect, it } from 'vitest';
import { Page } from '../src/ui/page';
import { apiFor, renderTree, sessionOut } from './render';

/** A button somebody presses as soon as it is drawn, before a slow machine comes to what follows the drawing. */
function PressedAtOnce() {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => button.current?.focus(), []);
  return (
    <button ref={button} type="button">
      Book
    </button>
  );
}

const heading = (name: string) => screen.getByRole('heading', { level: 1, name });

it('leaves the focus on a control of the page that has it already', async () => {
  renderTree(
    '/',
    apiFor(sessionOut()),
    <Page title="Rooms">
      <PressedAtOnce />
    </Page>,
  );
  await screen.findByRole('button', { name: 'Book' });
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Book' }));
});

it('moves it to the heading of a page at another address, from the link that led there or from beside the page', async () => {
  renderTree(
    '/',
    apiFor(sessionOut()),
    <>
      <nav>
        <Link to="/rooms">Side bar</Link>
      </nav>
      <Routes>
        <Route
          path="/rooms"
          element={
            <Page key="rooms" title="Rooms">
              <Link to="/">Back</Link>
            </Page>
          }
        />
        <Route path="*" element={<Page key="home" title="Home" />} />
      </Routes>
    </>,
  );
  const follow = async (name: string) => {
    const link = screen.getByRole('link', { name });
    link.focus();
    await act(async () => fireEvent.click(link));
  };
  await waitFor(() => expect(document.activeElement).toBe(heading('Home')));
  await follow('Side bar');
  expect(document.activeElement).toBe(heading('Rooms'));
  await follow('Back');
  expect(document.activeElement).toBe(heading('Home'));
});
