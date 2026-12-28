/**
 * The app's style files and MUI's on one page: a table's words break between syllables, never mid-word anywhere
 * (German "Organ/isatio/nen" at about 900 px), while an email address or a URL may still break anywhere; a link that
 * is a button looks like one; a refused group's edge; a plugin's own controls.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import { styled } from '@mui/material/styles';
import { cleanup, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { Email } from '../src/admin/entry';
import { AdminList } from '../src/admin/list';
import { FRAMED } from '../src/admin/rows';
import { Field, FieldGroup } from '../src/ui/field';
import { addSheet, removeSheets } from './css';
import { refusal, renderForm, renderPart } from './part';

afterEach(() => {
  cleanup(); // before the page is emptied: an open dialog takes itself out of it
  removeSheets();
  document.body.innerHTML = '';
});

describe('a list on the shared table', () => {
  it('breaks between words, a header’s long one between its syllables, and an address anywhere', () => {
    addSheet();
    renderPart(
      <AdminList
        caption="Members"
        empty="None."
        columns={[
          { key: 'email', label: 'Organisationen', cell: (email: string) => <Email>{email}</Email> },
          { key: 'role', label: 'Rolle', cell: () => 'Genehmigerin' },
        ]}
        rows={['someone@x.example']}
        rowKey={(email) => email}
      />,
    );
    const breaks = (element: Element) => {
      const { overflowWrap, hyphens } = getComputedStyle(element);
      return [overflowWrap, hyphens];
    };
    // `break-word`, not `anywhere`: a column is then never narrower than its longest word.
    expect(breaks(screen.getByRole('columnheader', { name: 'Organisationen' }))).toEqual(['break-word', 'auto']);
    // Nor does a cell's word get a hyphen: it may be a name, or a domain.
    const cell = breaks(screen.getByRole('cell', { name: 'Genehmigerin' }));
    expect([cell[0], cell[1] === 'auto']).toEqual(['break-word', false]);
    // An address is no word: it breaks where it must, and gets no hyphen that isn't in it.
    expect(breaks(screen.getByText('someone@x.example'))).toEqual(['anywhere', 'manual']);
  });
});

describe('a row’s name that leads to it', () => {
  const Mono = styled(Link)({ fontFamily: 'monospace' }); // a list's own link, as the webhooks' address is
  const names: Record<string, ReactNode> = {
    plain: <Link to="/roles/1">Planner</Link>,
    'with a style of its own': <Mono to="/roles/1">Planner</Mono>,
    'the look’s': (
      <MuiLink component={Link} to="/roles/1">
        Planner
      </MuiLink>
    ),
    'in a sentence': (
      <>
        See{' '}
        <MuiLink component={Link} to="/roles/1" underline="always">
          Planner
        </MuiLink>{' '}
        for more.
      </>
    ),
  };
  const line = (name: string) => {
    addSheet();
    renderPart(
      <AdminList
        caption="Roles"
        empty="None."
        columns={[{ key: 'name', label: 'Name', cell: (row: string) => names[row] }]}
        rows={[name]}
        rowKey={(row) => row}
      />,
    );
    return getComputedStyle(screen.getByRole('link', { name: 'Planner' })).textDecoration;
  };

  it.each(['plain', 'with a style of its own', 'the look’s'])('has no line under it: %s', (name) => {
    expect(line(name)).toBe('none');
  });

  it('keeps the line under a link in a sentence, which asks for it', () => {
    expect(line('in a sentence')).toMatch(/^underline/);
  });
});

describe('a link that looks like a button', () => {
  it('has its text in the middle, as a button has by itself, and no line under it', () => {
    addSheet();
    renderPart(
      <Button component={Link} to="/people/new">
        Add a person
      </Button>,
    );
    const looks = getComputedStyle(screen.getByRole('link', { name: 'Add a person' }));
    expect([looks.display, looks.alignItems, looks.justifyContent]).toEqual(['inline-flex', 'center', 'center']);
    expect(looks.textDecoration).toBe('none');
  });
});

describe('a framed group that was refused', () => {
  it('has the error’s edge, not the frame of the others', async () => {
    // The theme's colours come from MUI at run time: happy-dom drops a border whose colour it can't resolve.
    addSheet().append(':root { --mui-palette-error-main: #c32f3e; --mui-palette-divider: #e5e7ec; }');
    const { save } = renderForm(
      <FieldGroup name="rule" legend="Rule 1" sx={FRAMED}>
        <Field name="max" label="At most" />
      </FieldGroup>,
      { refuse: () => refusal('rule') },
    );
    const group = screen.getByRole('group', { name: 'Rule 1' });
    const edge = () => [getComputedStyle(group).borderLeftWidth, getComputedStyle(group).paddingLeft];
    expect(edge()).toEqual(['1px', 'calc(2 * 8px)']);
    save();
    await waitFor(() => expect(group.getAttribute('aria-invalid')).toBe('true'));
    expect(edge()).toEqual(['3px', 'calc(1.25 * 8px)']);
  });
});

describe('fields in a box of a group', () => {
  const gapOf = (box: ReactNode) => {
    addSheet();
    renderPart(
      <FieldGroup name="g" legend="When">
        {box}
      </FieldGroup>,
    );
    return getComputedStyle(screen.getByTestId('box')).rowGap || getComputedStyle(screen.getByTestId('box')).gap;
  };
  const fields = [<Field key="a" name="a" label="From" />, <Field key="b" name="b" label="Until" />];

  it('keep the distance of the others, unless the box says another', () => {
    expect(gapOf(<div data-testid="box">{fields}</div>)).toBe('14px');
    cleanup();
    expect(
      gapOf(
        <Box data-testid="box" sx={{ display: 'grid', gap: '4px' }}>
          {fields}
        </Box>,
      ),
    ).toBe('4px');
  });
});

describe('a plugin’s own editor of a field', () => {
  it('has the look of the app’s fields, and keeps what the plugin itself says', () => {
    addSheet().append(':root { --mui-palette-control-border: #888888; }');
    document.body.innerHTML =
      '<style>.my-editor { width: 5rem }</style>' +
      '<div class="field-editor"><input id="plain"><input id="own" class="my-editor">' +
      '<input id="box" type="checkbox"></div>';
    const looks = (id: string) => getComputedStyle(document.getElementById(id) as Element);
    expect([looks('plain').width, looks('plain').paddingLeft]).toEqual(['100%', '12px']);
    expect(looks('own').width).toBe('80px');
    expect([looks('box').width, looks('box').minHeight]).toEqual(['auto', '0']);
  });
});
