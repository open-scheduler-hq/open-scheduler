/** A folded part of a page: its button says whether it's open, and what is in it is sent with the form all the same. */
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Field } from '../src/ui/field';
import { Folded } from '../src/ui/folded';
import { renderForm, renderPart } from './part';

describe('a folded part', () => {
  it('is opened and closed by its name, which says so; closed, nobody meets what is in it', async () => {
    renderPart(
      <Folded summary="Past periods">
        <button type="button">Edit</button>
      </Folded>,
    );
    const name = screen.getByRole('button', { name: 'Past periods', expanded: false });
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(name);
    await user.keyboard('{Enter}');
    expect(name.getAttribute('aria-expanded')).toBe('true');
    const inside = await screen.findByRole('button', { name: 'Edit' });
    expect(screen.getByRole('group', { name: 'Past periods' }).contains(inside)).toBe(true);
    await user.tab();
    expect(document.activeElement).toBe(inside);
    fireEvent.click(name);
    expect(name.getAttribute('aria-expanded')).toBe('false');
  });

  it('can start open, and can be a heading of the page', () => {
    renderPart(
      <Folded summary="Due back later (1)" heading="h2" open>
        <p>Microscope</p>
      </Folded>,
    );
    const heading = screen.getByRole('heading', { level: 2, name: 'Due back later (1)' });
    expect(heading.contains(screen.getByRole('button', { name: 'Due back later (1)', expanded: true }))).toBe(true);
  });

  it('sends its fields with the form while it’s closed', () => {
    const { sent, save } = renderForm(
      <Folded summary="Add a comment">
        <Field name="comment" label="Comment" defaultValue="Thanks" />
      </Folded>,
    );
    save();
    expect(sent).toEqual([{ comment: 'Thanks' }]);
  });
});
