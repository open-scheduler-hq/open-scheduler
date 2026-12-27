/**
 * The app's theme (M11 spec §3): its colours and their contrast in light and dark, MUI's texts in the app's language,
 * paper that stays white, the focus ring, and the static style files that repeat a value of it.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Button from '@mui/material/Button';
import FormHelperText from '@mui/material/FormHelperText';
import Link from '@mui/material/Link';
import TextField from '@mui/material/TextField';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { appTheme, CONTROL, CONTROL_TOUCH } from '../src/theme/theme';
import { DayField } from '../src/ui/day-field';
import { Field, SelectField } from '../src/ui/field';
import { appCss } from './css';
import { renderPart } from './part';
import { pointer } from './pointer';
import { apiFor, renderTree, sessionOut } from './render';

const SCHEMES = ['light', 'dark'] as const;
const theme = appTheme('en');

/** A scheme's palette, as the theme gives it. */
function palette(scheme: (typeof SCHEMES)[number]) {
  const found = theme.colorSchemes[scheme]?.palette;
  if (!found) throw new Error(`no ${scheme} palette`);
  return found;
}

/** WCAG 2's relative luminance of `#rrggbb`. */
function luminance(color: string): number {
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color);
  if (!hex) throw new Error(`${color} isn't #rrggbb`);
  const [r = 0, g = 0, b = 0] = hex.slice(1).map((part) => {
    const value = Number.parseInt(part, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(text: string, ground: string): number {
  const [light = 0, dark = 0] = [luminance(text), luminance(ground)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

describe('the theme’s colours', () => {
  it('have one accent, the cobalt', () => {
    expect(palette('light').primary.main).toBe('#2F5BEA');
    expect(palette('dark').primary.main).toBe('#8FA8FF');
  });

  it.each(SCHEMES)('read at 4.5:1 or more as text, %s', (scheme) => {
    const { text, primary, error, warning, success, background, Alert } = palette(scheme);
    const inks = {
      text: text.primary,
      muted: text.secondary,
      primary: primary.main,
      error: error.main,
      warning: warning.main,
      success: success.main,
    };
    const pairs: [string, string, string][] = Object.entries(inks).flatMap(([name, ink]) => [
      [`${name} on paper`, ink, background.paper],
      [`${name} on the page`, ink, background.default],
    ]);
    pairs.push(
      ['text beside the page', text.primary, background.side],
      ['muted beside the page', text.secondary, background.side],
      ['text on a pointed-at row', text.primary, background.hover],
      ['muted on a pointed-at row', text.secondary, background.hover],
      ['the text on the accent', primary.contrastText, primary.main],
      ['the text on the accent, pointed at', primary.contrastText, primary.dark],
      ['a notice', text.primary, Alert.infoStandardBg],
      ['the current entry', primary.main, Alert.infoStandardBg],
      ['a warning', warning.main, Alert.warningStandardBg],
      ['a refusal', error.main, Alert.errorStandardBg],
    );
    for (const [name, ink, ground] of pairs) {
      expect(contrast(ink, ground), `${name}: ${ink} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('a control’s edge', () => {
  it.each(SCHEMES)('stands out at 3:1 or more, also pointed at, on every ground, %s', (scheme) => {
    const { control, background } = palette(scheme);
    for (const edge of [control.border, control.hover]) {
      for (const ground of [background.paper, background.default, background.side, background.hover]) {
        expect(contrast(edge, ground), `${edge} on ${ground}`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe('a button’s edge', () => {
  it('is quieter than a field’s: its words say where it is, and a list has one on every row', () => {
    for (const scheme of SCHEMES) {
      const { control, background } = palette(scheme);
      expect(contrast(control.quiet, background.paper)).toBeLessThan(contrast(control.border, background.paper) - 1);
      expect(contrast(control.quietHover, background.paper)).toBeGreaterThan(contrast(control.quiet, background.paper));
    }
    renderPart(
      <>
        <Button variant="outlined">Actions</Button>
        <TextField label="Name" id="name" />
      </>,
    );
    const { control } = palette('light');
    const edge = (element: Element | null | undefined) => element && getComputedStyle(element).borderTopColor;
    expect(edge(screen.getByRole('button', { name: 'Actions' }))).toBe(control.quiet);
    const field = screen.getByRole('textbox', { name: 'Name' });
    expect(edge(field.parentElement?.querySelector('fieldset'))).toBe(control.border);
  });
});

/** `ink` at `opacity` over `ground`. */
const faded = (ink: string, ground: string, opacity: number) =>
  `#${[1, 3, 5]
    .map((at) => [ink, ground].map((color) => Number.parseInt(color.slice(at, at + 2), 16)) as [number, number])
    .map(([over, under]) => Math.round(over * opacity + under * (1 - opacity)))
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')}`;

describe('a block on the timeline whose type is hidden', () => {
  it.each(SCHEMES)('is a quiet grey: its name reads, and it is no heavier than the bars around it, %s', (scheme) => {
    const css = readFileSync(join(import.meta.dirname, '..', 'src', 'theme', 'elements.css'), 'utf8');
    const mixed =
      /--os-private-color: color-mix\(in srgb, var\(--mui-palette-text-secondary\) (\d+)%, var\(--mui-palette-background-paper\)\);/;
    const share = Number(mixed.exec(css)?.[1]);
    const { text, background } = palette(scheme);
    const fill = faded(text.secondary, background.paper, share / 100);
    expect(contrast(text.primary, fill)).toBeGreaterThanOrEqual(7);
    // Seen on paper and on a holiday's shade (1.25:1).
    expect(contrast(fill, background.paper)).toBeGreaterThanOrEqual(1.45);
    expect(contrast(fill, background.paper)).toBeLessThanOrEqual(2);
  });
});

describe('what a field says without being filled', () => {
  it.each(SCHEMES)('reads at 4.5:1 or more: how a day is written, and a value one may only read, %s', (scheme) => {
    const { text, background } = palette(scheme);
    const placeholder = theme.colorSchemes[scheme]?.opacity?.inputPlaceholder ?? 0;
    expect(contrast(faded(text.primary, background.paper, placeholder), background.paper)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(text.secondary, background.side)).toBeGreaterThanOrEqual(4.5);
  });

  it('has the muted ink while disabled, in every kind of field and button', async () => {
    pointer.coarse = false;
    renderPart(
      <>
        <Field name="name" label="Name" defaultValue="Ana" disabled />
        <SelectField name="team" label="Team" options={[{ value: 'a', label: 'Sales' }]} disabled />
        <DayField name="joined" label="Joined" defaultValue="2027-03-04" disabled />
        <Button disabled>Export</Button>
        <Button disabled variant="text">
          Hide
        </Button>
        <Button disabled variant="contained" color="primary">
          Save
        </Button>
        <Button loading variant="contained" color="primary">
          Sending
        </Button>
      </>,
    );
    const ink = (label: string) =>
      getComputedStyle(screen.getByLabelText(label).closest('[class*="InputBase-root"]') as Element).color;
    const muted = palette('light').text.secondary;
    expect([ink('Name'), ink('Team'), ink('Joined')]).toEqual([muted, muted, muted]);
    const buttons = ['Export', 'Hide', 'Save'].map((name) => screen.getByRole('button', { name }));
    expect(buttons.map((button) => getComputedStyle(button).color)).toEqual([muted, muted, muted]);
    // A busy one is off too, but its spinner stands where its text is: MUI hides the text.
    expect(getComputedStyle(screen.getByRole('button', { name: /Sending/ })).color).toBe('transparent');
    const names = [...document.querySelectorAll('.MuiInputLabel-root')].map((label) => getComputedStyle(label).color);
    expect(names).toEqual([muted, muted, muted]);
  });
});

describe('what is wrong with a field', () => {
  it('has a line for each thing, wherever a form draws it', () => {
    renderPart(<FormHelperText error>{'First thing.\nSecond thing.'}</FormHelperText>);
    expect(getComputedStyle(screen.getByText(/First thing/)).whiteSpace).toBe('pre-line');
  });
});

describe('the theme’s controls', () => {
  it('keep a chosen toggle’s colour under the pointer, where grey would look like not chosen', () => {
    const { root } = (theme.components?.MuiToggleButton?.styleOverrides ?? {}) as {
      root: Record<string, Record<string, unknown>>;
    };
    const chosen = root['&.Mui-selected'] ?? {};
    expect(chosen.backgroundColor).toBeTruthy();
    expect(chosen['&:hover']).toEqual({ backgroundColor: chosen.backgroundColor });
  });

  it('are 44 px or more for a finger, in every size they have', () => {
    const TOUCH = '@media (pointer: coarse)';
    const short: string[] = [];
    let sizes = 0;
    for (const name of [
      'MuiButton',
      'MuiIconButton',
      'MuiToggleButton',
      'MuiTab',
      'MuiMenuItem',
      'MuiListItemButton',
      'MuiOutlinedInput',
      'MuiPickersOutlinedInput',
    ] as const) {
      const slots = theme.components?.[name]?.styleOverrides as Record<string, Record<string, unknown>>;
      for (const slot of Object.keys(slots).filter((key) => key === 'root' || key.startsWith('size'))) {
        const style = slots[slot] ?? {};
        for (const side of ['minHeight', 'height', 'width']) {
          if (typeof style[side] !== 'number') continue;
          sizes += 1;
          const touch = (style[TOUCH] as Record<string, unknown> | undefined)?.[side] ?? style[side];
          if (Number(touch) < CONTROL_TOUCH) short.push(`${name} ${slot} ${side}: ${touch}`);
        }
      }
    }
    expect(short).toEqual([]);
    expect(sizes).toBeGreaterThan(9);
  });
});

describe('the theme’s language', () => {
  it('is the app’s, for MUI’s own texts and the pickers’', () => {
    const german = appTheme('de').components;
    expect(german?.MuiAutocomplete?.defaultProps?.noOptionsText).toBe('Keine Optionen');
    expect(german?.MuiLocalizationProvider?.defaultProps?.localeText?.cancelButtonLabel).toBe('Abbrechen');
    expect(theme.components?.MuiAutocomplete?.defaultProps?.noOptionsText ?? 'No options').toBe('No options');
    expect(theme.components?.MuiLocalizationProvider?.defaultProps?.localeText?.cancelButtonLabel).toBe('Cancel');
  });
});

describe('paper', () => {
  it('is white: the dark colours are the screen’s alone', () => {
    const sheets = theme.generateStyleSheets();
    const dark = sheets.filter((sheet) => JSON.stringify(sheet).includes('#121317'));
    expect(dark).toHaveLength(1);
    expect(Object.keys(dark[0] ?? {})).toEqual(['@media screen']);
    // What is left on paper: `:root`'s, the light ones.
    expect(sheets.some((sheet) => Object.keys(sheet).some((selector) => selector.startsWith(':root,')))).toBe(true);
  });
});

describe('the style files beside the theme', () => {
  const page = readFileSync(join(import.meta.dirname, '..', 'src', 'theme', 'page.css'), 'utf8');

  it('draw the page’s ground, before the app’s script runs, in the theme’s colours', () => {
    const ground = /--mui-palette-background-default, light-dark\((#\w+), (#\w+)\)/.exec(page);
    expect(ground?.slice(1).map((color) => color.toUpperCase())).toEqual(
      SCHEMES.map((scheme) => palette(scheme).background.default.toUpperCase()),
    );
  });

  it('give the controls the theme’s heights', () => {
    expect([...page.matchAll(/--os-app-touch: (\d+)px;/g)].map((match) => Number(match[1]))).toEqual([
      CONTROL,
      CONTROL_TOUCH,
    ]);
  });

  it('name only variables the theme has', () => {
    const named = new Set([...appCss().matchAll(/var\((--mui-[\w-]+)/g)].map((match) => match[1] ?? ''));
    const made = new Set(
      theme.generateStyleSheets().flatMap((sheet) => JSON.stringify(sheet).match(/--mui-[\w-]+(?=":)/g) ?? []),
    );
    expect(named.size).toBeGreaterThan(5);
    expect([...named].filter((name) => !made.has(name))).toEqual([]);
  });
});

describe('the focus ring', () => {
  const RING = '#2F5BEA solid 2px';

  it('shows on a button, a link and a field reached with Tab', async () => {
    renderTree(
      '/',
      apiFor(sessionOut()),
      <>
        <Button>Save</Button>
        <Link href="/somewhere">More</Link>
        <Link component="button">Less</Link>
        <TextField label="Name" id="name" />
      </>,
    );
    const save = await screen.findByRole('button', { name: 'Save' });
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(save);
    expect(getComputedStyle(save).outline).toContain(RING);
    await user.tab();
    const more = screen.getByRole('link', { name: 'More' });
    expect(document.activeElement).toBe(more);
    expect(getComputedStyle(more).outline).toContain(RING);
    expect(getComputedStyle(save).outline).not.toContain(RING);
    await user.tab();
    expect(getComputedStyle(screen.getByRole('button', { name: 'Less' })).outline).toContain(RING);
    await user.tab();
    const field = screen.getByRole('textbox', { name: 'Name' });
    expect(document.activeElement).toBe(field);
    expect(getComputedStyle(field.parentElement as Element).boxShadow).toContain('0 0 0 3px');
  });
});
