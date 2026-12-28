/** The smaller shared parts: a menu's button, a list that is cards on a phone, an empty page, a page's head, a read. */
import MenuItem from '@mui/material/MenuItem';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { Link, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmButton } from '../src/ui/confirm-button';
import { Empty } from '../src/ui/empty';
import { Loaded, ShowMore } from '../src/ui/loaded';
import { MenuButton } from '../src/ui/menu-button';
import { Notice } from '../src/ui/notice';
import { Page } from '../src/ui/page';
import { useTouch } from '../src/ui/pointer';
import { ListCell, ListRow, ListTable } from '../src/ui/table';
import { mouse } from './controls';
import { renderPart } from './part';
import { apiFor, renderTree, sessionOut } from './render';

function Shows() {
  return <output>{useTouch() ? 'finger' : 'mouse'}</output>;
}

describe('useTouch', () => {
  it('says what the browser is pointed at with', () => {
    renderPart(<Shows />);
    expect(screen.getByRole('status').textContent).toBe('finger');
  });
  it('says so in the first drawing with a mouse', () => {
    mouse();
    renderPart(<Shows />);
    expect(screen.getByRole('status').textContent).toBe('mouse');
  });
});

describe('MenuButton', () => {
  const menu = (picked = vi.fn()) => (
    <MenuButton label="Acme" ariaLabel="Organization: Acme">
      {(close) => [
        <MenuItem
          key="a"
          onClick={() => {
            picked('a');
            close();
          }}
        >
          Beta
        </MenuItem>,
        <MenuItem key="b" component={Link} to="/elsewhere">
          Gamma
        </MenuItem>,
      ]}
    </MenuButton>
  );

  it('says what it opens and whether it’s open, by keys alone, and gets the focus back', async () => {
    const picked = vi.fn();
    renderPart(menu(picked));
    const button = screen.getByRole('button', { name: 'Organization: Acme' });
    expect([button.getAttribute('aria-haspopup'), button.getAttribute('aria-expanded')]).toEqual(['menu', 'false']);
    const user = userEvent.setup();
    await user.tab();
    await user.keyboard('{Enter}');
    const list = await screen.findByRole('menu', { name: 'Organization: Acme' });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe(list.closest('[id]')?.id);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(document.activeElement).toBe(button);
    await user.keyboard('{Enter}');
    await screen.findByRole('menu');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(picked.mock.calls).toEqual([['a']]);
  });

  it.each(['Escape', 'a choice'])('gets the focus back after %s when a press gave it none (Safari)', async (way) => {
    renderPart(menu());
    const button = screen.getByRole('button', { name: 'Organization: Acme' });
    fireEvent.click(button);
    const first = await screen.findByRole('menuitem', { name: 'Beta' });
    if (way === 'Escape') fireEvent.keyDown(first, { key: 'Escape' });
    else fireEvent.click(first);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(document.activeElement).toBe(button);
  });

  it('points down, and both ways where it switches between several', () => {
    renderPart(
      <>
        <MenuButton label="Actions">{() => <MenuItem>Do</MenuItem>}</MenuButton>
        <MenuButton label="Acme" look="quiet">
          {() => <MenuItem>Beta</MenuItem>}
        </MenuButton>
      </>,
    );
    expect(within(screen.getByRole('button', { name: 'Actions' })).getByTestId('ExpandMoreOutlinedIcon')).toBeTruthy();
    expect(within(screen.getByRole('button', { name: 'Acme' })).getByTestId('UnfoldMoreOutlinedIcon')).toBeTruthy();
  });

  it('closes when a link in it goes elsewhere', async () => {
    renderPart(
      <Routes>
        <Route path="*" element={menu()} />
      </Routes>,
    );
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Gamma' }));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });
});

describe('ListTable', () => {
  it('is a table with its name, its columns and its rows; each cell knows its column for a phone', () => {
    renderPart(
      <ListTable label="People" columns={['Name', 'Email', { label: 'Actions', hidden: true }]}>
        <ListRow rowKey="u-1">
          <ListCell label="Name">Ana</ListCell>
          <ListCell label="Email">ana@x.example</ListCell>
          <ListCell label="Actions" actions>
            <button type="button">Remove</button>
          </ListCell>
        </ListRow>
      </ListTable>,
    );
    const table = screen.getByRole('table', { name: 'People' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Name', 'Email', 'Actions']);
    const row = document.querySelector('[data-row="u-1"]') as HTMLElement;
    expect(within(table).getAllByRole('row')).toContain(row);
    expect(
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['Ana', 'ana@x.example', 'Remove']);
    expect(
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.getAttribute('data-label')),
    ).toEqual(['Name', 'Email', 'Actions']);
  });

  it('marks what isn’t there, which a card leaves out, and a title that is only a number, which keeps its name', () => {
    renderPart(
      <ListTable label="Rows" columns={['Row', 'Team', 'Email', 'Over', 'Hours', 'Note']}>
        <ListRow>
          <ListCell label="Row">{3}</ListCell>
          <ListCell label="Team">–</ListCell>
          <ListCell label="Email">{''}</ListCell>
          <ListCell label="Over">{false}</ListCell>
          <ListCell label="Hours">{0}</ListCell>
          <ListCell label="Note">0 – 1</ListCell>
        </ListRow>
      </ListTable>,
    );
    const cells = screen.getAllByRole('cell');
    const marked = (name: string) => cells.filter((cell) => cell.hasAttribute(name)).map((cell) => cell.dataset.label);
    expect(marked('data-none')).toEqual(['Team', 'Email', 'Over']);
    expect(marked('data-number')).toEqual(['Row', 'Hours']);
    expect(cells.map((cell) => cell.textContent)).toEqual(['3', '–', '', '', '0', '0 – 1']);
  });
});

describe('Empty', () => {
  it('says what isn’t there, why, and the next step', () => {
    renderPart(<Empty title="No people yet" text="Add the first one." action={<button type="button">Add</button>} />);
    expect(screen.getByText('No people yet')).toBeTruthy();
    expect(screen.getByText('Add the first one.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add' })).toBeTruthy();
  });
});

/** A menu's button, and a page that is there once `loading` is over. */
function LoadsLate(props: { loading: Promise<void> }) {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    props.loading.then(() => setLoaded(true));
  }, [props.loading]);
  return (
    <>
      <MenuButton label="Acme">
        {() => [<MenuItem key="b">Beta</MenuItem>, <MenuItem key="c">Gamma</MenuItem>]}
      </MenuButton>
      {loaded && <Page title="Approvals" />}
    </>
  );
}

describe('Page', () => {
  it('leaves the focus in a menu that was opened while the page was loading', async () => {
    let load = () => {};
    const loading = new Promise<void>((resolve) => {
      load = resolve;
    });
    // Signed in: else the app goes to the sign-in page in the middle of it, which closes the menu.
    renderTree('/x', apiFor(sessionOut()), <LoadsLate loading={loading} />);
    const user = userEvent.setup();
    const button = await screen.findByRole('button', { name: 'Acme' });
    button.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Beta' })));
    load();
    expect(await screen.findByText('Approvals')).toBeTruthy();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Gamma' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('has its heading with the focus, what stands under it, and its buttons beside it', async () => {
    renderTree(
      '/x',
      apiFor(null),
      <Page title="Approvals" subtitle="What waits for you" actions={<button type="button">New</button>}>
        <p>content</p>
      </Page>,
    );
    const heading = await screen.findByRole('heading', { level: 1, name: 'Approvals' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    await waitFor(() => expect(document.title).toBe('Approvals · Open Scheduler'));
    const main = screen.getByRole('main');
    expect(within(main).getByText('What waits for you')).toBeTruthy();
    expect(within(main).getByRole('button', { name: 'New' })).toBeTruthy();
  });
});

describe('Loaded', () => {
  it('says it’s loading, tells a problem with “Try again”, then shows what was read', () => {
    const reload = vi.fn();
    const view = (loading: boolean, problem: boolean) => (
      <Loaded
        loading={loading}
        problem={problem ? { title: '', status: 503, code: 'x', detail: 'Not now.', params: {} } : null}
        reload={reload}
      >
        <p>read</p>
      </Loaded>
    );
    const result = renderPart(view(true, false));
    expect(screen.getByText('Loading…').closest('[aria-busy="true"]')).toBeTruthy();
    result.again(view(false, true));
    expect(screen.getByRole('alert').textContent).toContain('Not now.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(reload).toHaveBeenCalledTimes(1);
    result.again(view(false, false));
    expect(screen.getByText('read')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Notice', () => {
  it('interrupts for a problem, and only says the rest', () => {
    renderPart(
      <>
        <Notice kind="error">Refused.</Notice>
        <Notice kind="success" role="status">
          Saved.
        </Notice>
        <Notice kind="info">By the way.</Notice>
      </>,
    );
    expect(screen.getByRole('alert').textContent).toBe('Refused.');
    expect(screen.getByRole('status').textContent).toBe('Saved.');
    expect(screen.getByText('By the way.').closest('[role="alert"], [role="status"]')).toBeNull();
  });
});

function Asks(props: { done(): void }) {
  const [on, setOn] = useState(true);
  return (
    <>
      <ConfirmButton
        label="Cancel booking"
        confirm="Yes, cancel it"
        question="It frees the days."
        onConfirm={props.done}
        disabled={!on}
      />
      <button type="button" onClick={() => setOn(false)}>
        off
      </button>
    </>
  );
}

describe('ConfirmButton', () => {
  it('asks in place, keeps on “Keep it”, acts on the answer, and gives the focus back', () => {
    const done = vi.fn();
    renderPart(<Asks done={done} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel booking' }));
    expect(screen.getByText('It frees the days.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Yes, cancel it' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel booking' }));
    expect(done).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel booking' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, cancel it' }));
    expect(done).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel booking' }));
  });
});

describe('ShowMore', () => {
  it('is there while there is more', () => {
    const more = vi.fn();
    const result = renderPart(<ShowMore more loading={false} onMore={more} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(more).toHaveBeenCalledTimes(1);
    result.again(<ShowMore more={false} loading={false} onMore={more} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
