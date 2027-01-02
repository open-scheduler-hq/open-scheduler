/**
 * The address of a dialog over its page (routing/dialog-address.ts): Back closes it, closing it leaves no step behind
 * in the history, and an address opened by itself closes to the page under it. With the browser's own history.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { lazy, Suspense, useEffect, useRef } from 'react';
import { BrowserRouter, Link, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type DialogAddress,
  useBookingDialog,
  useLeft,
  useNewDialog,
  usePageQuery,
  useQueryDialog,
  useRouteDialog,
  withChosen,
} from '../src/routing/dialog-address';

const drawn = vi.fn();
/** The week of every single render. */
const weeks = vi.fn();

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
/** A list whose entries have pages of their own: only what adds one is a dialog over it. */
function Adding() {
  const dialog = useNewDialog();
  return (
    <>
      <Link to="/labs/one">One’s page</Link>
      <Page dialog={dialog} />
    </>
  );
}

/** A page with a view in its address, which it writes anew by itself, also while details stand over it. */
function Views() {
  const [search, setSearch] = usePageQuery();
  const remembered = useRef(search);
  weeks(search.get('week'));
  return (
    <>
      <p>week: {search.get('week') ?? 'none'}</p>
      <Link to="/views">Views</Link>
      <button
        type="button"
        onClick={() => {
          remembered.current = search;
        }}
      >
        Remember
      </button>
      <button
        type="button"
        onClick={() => {
          const next = new URLSearchParams(remembered.current);
          next.set('week', '3');
          setSearch(next);
        }}
      >
        Write it
      </button>
      <button type="button" onClick={() => setSearch(new URLSearchParams({ week: '2' }))}>
        Next week
      </button>
      <button
        type="button"
        onClick={() => {
          // Before the first of them is drawn.
          setSearch((now) => withChosen(now, { week: '4' }));
          setSearch((now) => withChosen(now, { view: 'day' }));
        }}
      >
        Both at once
      </button>
      <button
        type="button"
        onClick={() => {
          for (const week of ['4', '', '4']) setSearch((now) => withChosen(now, { week }));
        }}
      >
        To and fro
      </button>
      <button
        type="button"
        onClick={() => {
          setSearch(new URLSearchParams({ week: '4' }));
          setSearch(new URLSearchParams(search));
        }}
      >
        Four and back
      </button>
      <Link
        to="/views"
        onClick={() => {
          setSearch(new URLSearchParams({ week: '4' }));
        }}
      >
        Four, then none
      </Link>
      <Link to="/views?week=4">Fourth</Link>
      <Link to="/late">Late page</Link>
      <button type="button" onClick={() => setSearch((now) => withChosen(now, { view: 'month' }))}>
        Month
      </button>
      <Page dialog={useBookingDialog()} />
    </>
  );
}

/** What a page is told when something it waited for is there. */
function Waiting() {
  const left = useLeft();
  return (
    <>
      <Link to="/late">Late page</Link>
      <Link to="/wait?step=2">Next step</Link>
      <button type="button" onClick={() => told(left())}>
        The answer
      </button>
    </>
  );
}
const told = vi.fn();

/** A page that takes long to draw: until it is there, the page before it stays. */
let arrive = () => {};
const Late = lazy(
  () =>
    new Promise<{ default: () => React.ReactNode }>((done) => {
      arrive = () => done({ default: () => <p>the late page</p> });
    }),
);

function at(address: string) {
  window.history.replaceState(null, '', '/before');
  window.history.pushState(null, '', address);
  render(
    <BrowserRouter>
      <Suspense>
        <Routes>
          <Route path="/before" element={<p>before</p>} />
          <Route path="/list" element={<Query />} />
          <Route path="/views" element={<Views />} />
          <Route path="/hooks/:hook?" element={<Routed />} />
          <Route path="/labs/new?" element={<Adding />} />
          <Route path="/labs/:lab" element={<p>a page</p>} />
          <Route path="/late" element={<Late />} />
          <Route path="/wait" element={<Waiting />} />
        </Routes>
      </Suspense>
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

  it('closes at once also when its link was pressed twice before it was drawn, as a double click does', async () => {
    at(list);
    await says('none');
    const link = screen.getByRole('link', { name: 'One' });
    act(() => {
      link.click();
      link.click();
    });
    await says('a/1');
    press('Close');
    await says('none');
    expect(where()).toBe(list);
    await back();
    await screen.findByText('before');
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

describe('a dialog’s address `…/new` over a list whose entries have pages of their own', () => {
  it('opens it over the list, which stays drawn, and Back closes it', async () => {
    at('/labs?q=lab');
    await says('none');
    follow('Add');
    await says('new');
    expect(where()).toBe('/labs/new?q=lab&place=lab');
    await back();
    await says('none');
    expect(where()).toBe('/labs?q=lab');
    expect(drawn).toHaveBeenCalledTimes(1);
  });

  it('opened by itself, closes to the list; an entry’s page is none of it', async () => {
    at('/labs/new');
    await says('new');
    press('Close');
    await says('none');
    expect(where()).toBe('/labs');
    follow('One’s page');
    await screen.findByText('a page');
    await back();
    await says('none');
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
    // What it wrote meanwhile stays, though the step of the details is gone.
    expect(screen.getByText('week: 2')).toBeTruthy();
    expect(where()).toBe('/views?week=2');
    // Not another step of the page: one step back is what was before it.
    await back();
    await screen.findByText('before');
  });

  it('shows what it wrote at once when they close, never what was before', async () => {
    at('/views?week=1');
    press('Two');
    await says('two');
    press('Next week');
    await screen.findByText('week: 2');
    weeks.mockClear();
    press('Close');
    await says('none');
    await waitFor(() => expect(where()).toBe('/views?week=2'));
    expect(weeks.mock.calls.flat()).not.toContain('1');
  });

  it('asks for one step back, no more, when the page writes while they close', async () => {
    at('/views?week=1');
    press('Two');
    await says('two');
    const go = vi.spyOn(window.history, 'go');
    // The step back comes later than what is written now. (Here it is dropped then; a browser takes it.)
    act(() => {
      screen.getByRole('button', { name: 'Close' }).click();
      screen.getByRole('button', { name: 'Next week' }).click();
    });
    await screen.findByText('week: 2');
    expect(go.mock.calls).toEqual([[-1]]);
    go.mockRestore();
  });

  it('is as a link in them has it, where they lead to the page anew', async () => {
    at('/views?week=1');
    press('Two');
    await says('two');
    press('Next week');
    await screen.findByText('week: 2');
    follow('Views');
    await screen.findByText('week: none');
    expect(where()).toBe('/views');
  });

  it('keeps each of two choices made before the first is drawn, and nothing of a page that was left', async () => {
    at('/views?team=a');
    press('Both at once');
    await screen.findByText('week: 4');
    expect(where()).toBe('/views?team=a&week=4&view=day');
    press('Month');
    await waitFor(() => expect(where()).toBe('/views?team=a&week=4&view=month'));
    follow('Views');
    await screen.findByText('week: none');
    press('Month');
    await waitFor(() => expect(where()).toBe('/views?view=month'));
  });

  it('keeps details that a link opens in the same moment as the page writes', async () => {
    at('/views?week=2');
    await says('none');
    act(() => {
      screen.getByRole('link', { name: 'One' }).click();
      screen.getByRole('button', { name: 'Month' }).click();
    });
    await says('a/1');
    expect(where()).toBe('/views?week=2&booking=a%2F1&view=month');
    press('Close');
    await says('none');
    await waitFor(() => expect(where()).toBe('/views?week=2&view=month'));
    await back();
    await screen.findByText('before');
  });

  it('doesn’t open details again that are closing while the page writes', async () => {
    at('/views?week=2');
    await says('none');
    follow('One');
    await says('a/1');
    window.addEventListener('popstate', () => screen.getByRole('button', { name: 'Month' }).click(), { once: true });
    await back();
    await says('none');
    expect(where()).toBe('/views?week=2&view=month');
  });

  it('writes nothing any more once a link has led away, though it stays until the next page is drawn', async () => {
    at('/views');
    await says('none');
    follow('Late page');
    expect(where()).toBe('/late');
    press('Month'); // as a calendar does by itself, when its width has changed
    await act(async () => {});
    expect(where()).toBe('/late');
    await act(async () => arrive());
    await screen.findByText('the late page');
    await back();
    expect(where()).toBe('/views');
  });

  it('makes a choice from the page that a link led to, whatever was written before it at once', async () => {
    at('/views?week=1');
    // Written twice, with another in between.
    press('To and fro');
    await screen.findByText('week: 4');
    follow('Views');
    await screen.findByText('week: none');
    press('Month');
    await waitFor(() => expect(where()).toBe('/views?view=month'));
    // Back at what is drawn already.
    press('Four and back');
    await waitFor(() => expect(where()).toBe('/views?view=month'));
    follow('Fourth');
    await screen.findByText('week: 4');
    press('Month');
    await waitFor(() => expect(where()).toBe('/views?week=4&view=month'));
    // A link follows before what was written is drawn, to what was drawn before.
    follow('Views');
    await screen.findByText('week: none');
    follow('Four, then none');
    await waitFor(() => expect(where()).toBe('/views'));
    press('Month');
    await waitFor(() => expect(where()).toBe('/views?view=month'));
  });

  it('leaves the steps before the page as they were', async () => {
    at('/views?week=5');
    await screen.findByText('week: 5');
    follow('Views');
    await screen.findByText('week: none');
    press('Two');
    await says('two');
    press('Next week');
    await screen.findByText('week: 2');
    press('Close');
    await waitFor(() => expect(where()).toBe('/views?week=2'));
    await back();
    await screen.findByText('week: 5');
    expect(where()).toBe('/views?week=5');
  });

  it('writes without details that are gone', async () => {
    at('/views?booking=one&week=1');
    await says('one');
    press('Remember');
    press('Close');
    await says('none');
    press('Write it');
    await screen.findByText('week: 3');
    expect(where()).toBe('/views?week=3');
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

describe('whether a page has been left', () => {
  it('is so from the moment a link leads away, though the next page isn’t drawn yet; not for a step of its own', async () => {
    at('/wait');
    const answer = await screen.findByRole('button', { name: 'The answer' });
    act(() => answer.click());
    act(() => {
      screen.getByRole('link', { name: 'Next step' }).click();
      answer.click();
    });
    expect(told.mock.calls).toEqual([[false], [false]]);
    act(() => {
      screen.getByRole('link', { name: 'Late page' }).click();
      answer.click();
    });
    expect(told).toHaveBeenLastCalledWith(true);
  });
});
