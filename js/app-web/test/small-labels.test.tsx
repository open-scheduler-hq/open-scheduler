/**
 * The rule for the small labels (docs/developers/web-app.md): a word that says what something is, or how it stands, is
 * a `Tag`, and a booking's status a `StatusChip`, which is one. MUI's `Chip` itself is for what can be pressed or taken
 * away, holds a picture, or counts.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import CheckOutlined from '@mui/icons-material/CheckOutlined';
import { ThemeProvider } from '@mui/material/styles';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { appTheme } from '../src/theme/theme';
import { Tag } from '../src/ui/tag';

const SRC = resolve(import.meta.dirname, '../src');

/** What brings MUI's `Chip` into a file, under whatever name. */
const IMPORT = /from '@mui\/material\/Chip'|import (\{[^}]*\bChip\b[^}]*\}|\* as \w+) from '@mui\/material'/;

/** The files that draw a `Chip` of their own, and why it's no `Tag`. */
const CHIPS: Record<string, string> = {
  'admin/chips-field.tsx': 'can be taken away',
  'products/equipment/find-form.tsx': 'can be pressed',
  'products/leave/off-today.tsx': 'counts, and holds a picture',
  'shell/approvals-count.tsx': 'counts',
  'ui/tag.tsx': 'the Tag',
  'visitors/parts.tsx': 'can be pressed',
};

afterEach(cleanup);

describe('the small labels', () => {
  it.each([
    "import Chip from '@mui/material/Chip';",
    "import Label from '@mui/material/Chip';",
    "import { Box, Chip as Label } from '@mui/material';",
    "import * as M from '@mui/material';",
  ])('are found however MUI’s Chip comes in: %s', (line) => {
    expect(line).toMatch(IMPORT);
  });

  it('aren’t taken for one where another part comes in', () => {
    expect("import { Box } from '@mui/material';\nimport { Chip } from './own';").not.toMatch(IMPORT);
  });

  it('are Tags, except for what can be pressed or taken away, holds a picture, or counts', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.tsx'));
    const drawing = files.filter((file) => IMPORT.test(readFileSync(join(SRC, file), 'utf8')));
    expect(drawing.map((file) => relative(SRC, join(SRC, file)).replaceAll('\\', '/')).sort()).toEqual(
      Object.keys(CHIPS).sort(),
    );
  });

  it('may stand in a line of text, with an icon before the word', () => {
    render(
      <ThemeProvider theme={appTheme('en')}>
        <p>
          Projector{' '}
          <Tag tone="success" icon={<CheckOutlined data-testid="icon" />}>
            Free
          </Tag>
        </p>
      </ThemeProvider>,
    );
    const tag = screen.getByText('Free').closest('.MuiChip-root');
    expect(tag?.tagName).toBe('SPAN');
    expect(tag?.contains(screen.getByTestId('icon'))).toBe(true);
  });
});
