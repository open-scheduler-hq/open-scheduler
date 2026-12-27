/**
 * The address of a dialog over its page (routing/dialog-address.ts): Back closes it, closing it leaves no step behind
 * in the history, and an address opened by itself closes to the page under it. With the browser's own history.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { BrowserRouter, Link, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type DialogAddress,
  useBookingDialog,
  usePageQuery,
  useQueryDialog,
  useRouteDialog,
} from '../src/routing/dialog-address';

const drawn = vi.fn();

function Page(props: { dialog: DialogAddress }) {
  const { dialog } = props;
  useEffect(() => {
    drawn();
  }, []);
  return (
    <>
      <Link {...dialog.link('new', { place: 'lab' })}>Add</Link>
      <Link {...dialog.link('a/1')}>One</Link>
      <button type="button" onClick={() => dialog.open('two')}>
        Two
      </button>
      <p>open: {dialog.value ?? 'none'}</p>
      {dialog.value && (
        <button
          type="button"
          onClick={() => {
            dialog.close();
            dialog.close(); // pressed twice, or saved while it closes
          }}
        >
          Close
        </button>
      )}
    </>
  );
}

const Query = () => <Page dialog={useQueryDialog('item', ['place'])} />;
const Routed = () => <Page dialog={useRouteDialog('hook', ['place'])} />;

/** A page with a view in its address, which it writes anew by itself, also while details stand over it. */
function Views() {
  const [search, setSearch] = usePageQuery();
  return (
    <>
      <p>week: {search.get('week') ?? 'none'}</p>
      <button type="button" onClick={() => setSearch(new URLSearchParams({ week: '2' }))}>
        Next week
      </button>
      <Page dialog={useBookingDialog()} />
    </>
  );
}

function at(address: string) {
  window.history.replaceState(null, '', '/before');
  window.history.pushState(null, '', address);
  render(
    <BrowserRouter>
      <Routes>
        <Route path="/before" element={<p>before</p>} />
        <Route path="/list" element={<Query />} />
        <Route path="/views" element={<Views />} />
        <Route path="/hooks/:hook?" element={<Routed />} />
      </Routes>
    </BrowserRouter>,
  );
}
const where = () => `${window.location.pathname}${window.location.search}`;
const says = (value: string) => screen.findByText(`open: ${value}`);
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const follow = (name: string) => fireEvent.click(screen.getByRole('link', { name }));
const back = () => act(async () => window.history.back());

afterEach(() => {
  drawn.mockClear();
  window.history.replaceState(null, '', '/');
});

describe.each([
  ['in the query', '/list?q=lab', '/list?q=lab&item=new&place=lab', '/list?q=lab&item=a%2F1', '/list?q=lab&item=two'],
  ['a route', '/hooks?q=lab', '/hooks/new?q=lab&place=lab', '/hooks/a%2F1?q=lab', '/hooks/two?q=lab'],
])('a dialog’s address %s', (_, list, adding, one, two) => {
  it('opens it over the page, which stays drawn, and Back closes it', async () => {
    at(list);
    await says('none');
    follow('One');
    await says('a/1');
    expect(where()).toBe(one);
    await back();
    await says('none');
    expect(where()).toBe(list);
    press('Two');
    await says('two');
    expect(where()).toBe(two);
    expect(drawn).toHaveBeenCalledTimes(1);
  });

  it('closes to the step before, so Back then goes on from the page', async () => {
    at(list);
    await says('none');
    follow('One');
    await says('a/1');
    press('Close');
    await says('none');
    expect(where()).toBe(list);
    await back();
    await screen.findByText('before');
  });

  it('opened by itself, closes to the page without a new step', async () => {
    at(one);
    await says('a/1');
    press('Close');
    await says('none');
    expect(where()).toBe(list);
    await back();
    await screen.findByText('before');
  });

  it('can be opened again after it was closed', async () => {
    at(list);
    for (const _ of [1, 2]) {
      follow('One');
      await says('a/1');
      press('Close');
      await says('none');
    }
    await waitFor(() => expect(where()).toBe(list));
  });

  it('closes again after the browser’s Forward brought it back', async () => {
    at(list);
    await says('none');
    follow('One');
    await says('a/1');
    for (const _ of [1, 2]) {
      press('Close');
      await says('none');
      expect(where()).toBe(list);
      await act(async () => window.history.forward());
      await says('a/1');
    }
    await back();
    await says('none');
  });

  it('takes along what it needs, and leaves none of it behind', async () => {
    at(list);
    follow('Add');
    await says('new');
    expect(where()).toBe(adding);
    press('Close');
    await says('none');
    expect(where()).toBe(list);
  });
});

it('a dialog’s address by itself drops what came with it', async () => {
  at('/list?item=new&place=lab&q=lab');
  await says('new');
  press('Close');
  await says('none');
  expect(where()).toBe('/list?q=lab');
});

describe('a page that writes its own query', () => {
  it('keeps the details over it, and closing them still goes back', async () => {
    at('/views');
    press('Two');
    await says('two');
    press('Next week');
    await screen.findByText('week: 2');
    expect(new URLSearchParams(window.location.search).get('booking')).toBe('two');
    press('Close');
    await says('none');
    // The step of the details is gone, not another one of the page: one step back is what was before it.
    await back();
    await screen.findByText('before');
  });

  it('holds nothing of details that were closed', async () => {
    at('/views?booking=one');
    await says('one');
    press('Close');
    await says('none');
    press('Next week');
    await screen.findByText('week: 2');
    expect(where()).toBe('/views?week=2');
  });
});
