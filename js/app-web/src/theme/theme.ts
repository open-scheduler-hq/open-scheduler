/**
 * The web app's look (M11 spec §3): calm and modern. Neutral greys with hairlines, one cobalt accent, Inter, corners of
 * 8 px, controls of 36 px (44 px for a finger), and shadows only under what floats. This file is the one place with
 * these values: `page.css` and `elements.css` beside it hand them on to the styles and the elements, as the variables
 * MUI makes of them (`--mui-palette-…`).
 */
import { deDE, enUS } from '@mui/material/locale';
import { createTheme, type Theme, type ThemeOptions } from '@mui/material/styles';
import type {} from '@mui/material/themeCssVarsAugmentation';
import { deDE as pickersDe, enUS as pickersEn } from '@mui/x-date-pickers/locales';
import type {} from '@mui/x-date-pickers/themeAugmentation';

declare module '@mui/material/styles' {
  interface TypeBackground {
    /** What stands beside the page: the sidebar. */
    side: string;
    /** A row or a control the mouse is over. */
    hover: string;
  }
  interface Palette {
    /**
     * A control's edge. `border` says where a field or a switch is, so it is 3:1 on every ground, unlike the hairline
     * (`divider`). `quiet` is around what its own words name: a button, a chip. Each has its darker one, pointed at.
     */
    control: { border: string; hover: string; quiet: string; quietHover: string };
  }
  interface PaletteOptions {
    control?: Palette['control'];
  }
}

/** A control's height in pixels: with a mouse, and with a finger. */
export const CONTROL = 36;
export const CONTROL_TOUCH = 44;

/** Pointed at with a finger. */
export const TOUCH = '@media (pointer: coarse)';
const INTER = '"Inter Variable", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
/** A disabled field: its value may still be read by who may not change it (a colleague's first day). */
const READ_ONLY = {
  color: 'var(--mui-palette-text-secondary)',
  backgroundColor: 'var(--mui-palette-background-side)',
};
export const FLOAT =
  '0 0 0 1px var(--mui-palette-divider), 0 8px 28px -6px rgb(15 18 28 / 0.18), 0 2px 6px rgb(15 18 28 / 0.06)';

const look: ThemeOptions = {
  cssVariables: { colorSchemeSelector: 'data-scheme' },
  shape: { borderRadius: 8 },
  spacing: 8,
  // The ring around what the keyboard reached, on every part of MUI's; without it they show none, or a faint tint.
  focusVisible: true,
  // Nothing slides, grows or fades in for a person whose system asks for less motion.
  motion: { reducedMotion: 'system' },
  colorSchemes: {
    light: {
      // How a day is written, in an empty field: 4.5:1.
      opacity: { inputPlaceholder: 0.62 },
      palette: {
        primary: { main: '#2F5BEA', dark: '#2348C6', light: '#5B7EF2', contrastText: '#FFFFFF' },
        secondary: { main: '#5B6270', contrastText: '#FFFFFF' },
        error: { main: '#C32F3E' },
        warning: { main: '#9A5B00' },
        success: { main: '#177A4B' },
        info: { main: '#2F5BEA' },
        text: { primary: '#16181D', secondary: '#5B6270', disabled: '#9198A5' },
        background: { default: '#FFFFFF', paper: '#FFFFFF', side: '#F8F9FB', hover: '#F5F6F8' },
        divider: '#E5E7EC',
        control: { border: '#868D9B', hover: '#6B7280', quiet: '#CDD1D9', quietHover: '#9BA2AF' },
        action: { hover: 'rgb(22 24 29 / 0.045)', selected: 'rgb(47 91 234 / 0.09)', focus: 'rgb(47 91 234 / 0.14)' },
        Alert: {
          infoStandardBg: '#EFF3FE',
          warningStandardBg: '#FEF5E6',
          errorStandardBg: '#FDEEF0',
          successStandardBg: '#E9F6EF',
        },
      },
    },
    dark: {
      opacity: { inputPlaceholder: 0.55 },
      palette: {
        primary: { main: '#8FA8FF', dark: '#A9BCFF', light: '#B9C8FF', contrastText: '#0D1226' },
        secondary: { main: '#A2A8B4', contrastText: '#111216' },
        error: { main: '#FF8C95' },
        warning: { main: '#F2B760' },
        success: { main: '#6BD19B' },
        info: { main: '#8FA8FF' },
        text: { primary: '#ECEDF1', secondary: '#A2A8B4', disabled: '#6A707D' },
        background: { default: '#121317', paper: '#17191E', side: '#0F1013', hover: '#1F2127' },
        divider: '#2A2D35',
        control: { border: '#6A7180', hover: '#8A91A0', quiet: '#3B3F4A', quietHover: '#5F6675' },
        action: {
          hover: 'rgb(236 237 241 / 0.06)',
          selected: 'rgb(143 168 255 / 0.15)',
          focus: 'rgb(143 168 255 / 0.2)',
        },
        Alert: {
          infoStandardBg: '#1B2238',
          warningStandardBg: '#2F2615',
          errorStandardBg: '#33191D',
          successStandardBg: '#15291F',
        },
      },
    },
  },
  typography: {
    fontFamily: INTER,
    fontSize: 14,
    fontWeightMedium: 550,
    fontWeightBold: 650,
    h1: { fontSize: '1.625rem', lineHeight: 1.25, fontWeight: 600, letterSpacing: '-0.022em' },
    h2: { fontSize: '1.125rem', lineHeight: 1.35, fontWeight: 600, letterSpacing: '-0.014em' },
    h3: { fontSize: '1rem', lineHeight: 1.4, fontWeight: 600, letterSpacing: '-0.01em' },
    h4: { fontSize: '1.5rem', lineHeight: 1.2, fontWeight: 600, letterSpacing: '-0.022em' },
    h5: { fontSize: '1.25rem', lineHeight: 1.3, fontWeight: 600, letterSpacing: '-0.018em' },
    h6: { fontSize: '1rem', lineHeight: 1.4, fontWeight: 600, letterSpacing: '-0.01em' },
    subtitle1: { fontSize: '0.9375rem', lineHeight: 1.45, fontWeight: 550 },
    subtitle2: { fontSize: '0.8125rem', lineHeight: 1.45, fontWeight: 550 },
    body1: { fontSize: '0.875rem', lineHeight: 1.55 },
    body2: { fontSize: '0.8125rem', lineHeight: 1.5 },
    caption: { fontSize: '0.75rem', lineHeight: 1.45 },
    button: { fontSize: '0.875rem', lineHeight: 1.4, fontWeight: 550, letterSpacing: 0, textTransform: 'none' },
    overline: { fontSize: '0.75rem', lineHeight: 1.4, fontWeight: 550, letterSpacing: 0, textTransform: 'none' },
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        body: { fontSize: '0.875rem', lineHeight: 1.55, fontFeatureSettings: '"cv11", "ss03", "calt"' },
        h1: { textWrap: 'balance' },
      },
    },
    MuiButtonBase: {
      defaultProps: { disableRipple: true },
      // The browser gives a button a font of its own; MUI's own ones with a text say theirs after this.
      styleOverrides: { root: { fontFamily: 'inherit' } },
    },
    MuiButton: {
      defaultProps: { disableElevation: true, variant: 'outlined', color: 'inherit' },
      styleOverrides: {
        root: {
          minHeight: CONTROL,
          paddingBlock: 6,
          paddingInline: 14,
          whiteSpace: 'nowrap',
          // Off, it still says what isn't there: MUI's own faint ink is hard to read.
          // Not a busy one, which is off too: its text gives way to the spinner.
          '&.Mui-disabled:not(.MuiButton-loading)': { color: READ_ONLY.color },
          [TOUCH]: { minHeight: CONTROL_TOUCH },
        },
        outlined: {
          borderColor: 'var(--mui-palette-control-quiet)',
          backgroundColor: 'var(--mui-palette-background-paper)',
          '&:hover': {
            backgroundColor: 'var(--mui-palette-background-hover)',
            borderColor: 'var(--mui-palette-control-quietHover)',
          },
        },
        text: { paddingInline: 10 },
        sizeSmall: {
          minHeight: 30,
          paddingBlock: 3,
          paddingInline: 10,
          fontSize: '0.8125rem',
          [TOUCH]: { minHeight: CONTROL_TOUCH },
        },
        sizeLarge: { minHeight: CONTROL_TOUCH, fontSize: '0.9375rem' },
        startIcon: { marginInlineStart: -2, marginInlineEnd: 7, '& > *:nth-of-type(1)': { fontSize: 18 } },
      },
    },
    MuiIconButton: {
      styleOverrides: {
        root: {
          borderRadius: 8,
          width: CONTROL,
          height: CONTROL,
          padding: 6,
          [TOUCH]: { width: CONTROL_TOUCH, height: CONTROL_TOUCH },
        },
        sizeSmall: { width: 30, height: 30, padding: 4, [TOUCH]: { width: CONTROL_TOUCH, height: CONTROL_TOUCH } },
      },
    },
    MuiPaper: {
      defaultProps: { elevation: 0 },
      styleOverrides: { root: { backgroundImage: 'none' }, outlined: { borderColor: 'var(--mui-palette-divider)' } },
    },
    MuiCard: { defaultProps: { variant: 'outlined' }, styleOverrides: { root: { borderRadius: 10 } } },
    MuiCardContent: { styleOverrides: { root: { padding: 16, '&:last-child': { paddingBottom: 16 } } } },
    // The label stands above its field: the look's own way, so every TextField has it.
    MuiFormControl: { defaultProps: { fullWidth: true } },
    MuiInputLabel: {
      defaultProps: { shrink: true },
      styleOverrides: {
        root: {
          position: 'static',
          transform: 'none',
          maxWidth: '100%',
          marginBottom: 6,
          fontSize: '0.8125rem',
          lineHeight: 1.45,
          fontWeight: 550,
          whiteSpace: 'normal',
          color: 'var(--mui-palette-text-primary)',
          '&.Mui-focused': { color: 'var(--mui-palette-text-primary)' },
          // A refused field takes the focus: its name stays red then too.
          '&.Mui-error': { color: 'var(--mui-palette-error-main)' },
          '&.Mui-disabled': { color: READ_ONLY.color },
        },
      },
    },
    MuiFormLabel: {
      styleOverrides: { root: { fontSize: '0.8125rem', fontWeight: 550, color: 'var(--mui-palette-text-primary)' } },
    },
    MuiOutlinedInput: {
      styleOverrides: {
        root: {
          minHeight: CONTROL,
          backgroundColor: 'var(--mui-palette-background-paper)',
          fontSize: '0.875rem',
          transition: 'box-shadow 120ms',
          [TOUCH]: { minHeight: CONTROL_TOUCH, fontSize: '1rem' },
          '& .MuiOutlinedInput-notchedOutline': {
            top: 0,
            borderColor: 'var(--mui-palette-control-border)',
            '& legend': { display: 'none' },
          },
          '&:hover:not(.Mui-focused, .Mui-error, .Mui-disabled) .MuiOutlinedInput-notchedOutline': {
            borderColor: 'var(--mui-palette-control-hover)',
          },
          '&.Mui-focused': { boxShadow: '0 0 0 3px var(--mui-palette-action-focus)' },
          '&.Mui-focused .MuiOutlinedInput-notchedOutline': { borderWidth: 1 },
          // Tab into a system's date field: Safari sends no `focusin`, so React, and MUI with it, never hears of it.
          '&:has(> input:focus):not(.Mui-focused)': {
            boxShadow: '0 0 0 3px var(--mui-palette-action-focus)',
            '& .MuiOutlinedInput-notchedOutline': { borderColor: 'var(--mui-palette-primary-main)' },
          },
          '&.Mui-disabled': READ_ONLY,
        },
        input: {
          padding: '7px 12px',
          height: 22,
          boxSizing: 'content-box',
          '&.Mui-disabled': { WebkitTextFillColor: READ_ONLY.color },
        },
        multiline: { padding: 0, '& textarea': { padding: '8px 12px', height: 'auto' } },
      },
    },
    // The date and time fields draw their own outline: the same label, height and edge as MUI's own fields.
    MuiPickersOutlinedInput: {
      styleOverrides: {
        root: {
          minHeight: CONTROL,
          paddingInline: 12,
          backgroundColor: 'var(--mui-palette-background-paper)',
          fontSize: '0.875rem',
          [TOUCH]: { minHeight: CONTROL_TOUCH, fontSize: '1rem' },
          '& .MuiPickersOutlinedInput-notchedOutline': { top: 0, '& legend': { display: 'none' } },
          '&:not(.Mui-focused, .Mui-error, :hover) .MuiPickersOutlinedInput-notchedOutline': {
            borderColor: 'var(--mui-palette-control-border)',
          },
          '&.Mui-focused': { boxShadow: '0 0 0 3px var(--mui-palette-action-focus)' },
          '&.Mui-focused:not(.Mui-error) .MuiPickersOutlinedInput-notchedOutline': { borderWidth: 1 },
          '&.Mui-disabled': READ_ONLY,
          '& .MuiPickersSectionList-root': { paddingBlock: 6 },
          '& .MuiPickersInputBase-sectionsContainer': { minWidth: 0 },
          '& .MuiInputAdornment-root': { marginLeft: 0 },
          '& .MuiInputAdornment-root .MuiSvgIcon-root': { fontSize: 18 },
        },
      },
    },
    MuiSelect: {
      styleOverrides: {
        // MUI's own rule for the open list's room at the right is stronger than the field's padding.
        select: {
          minHeight: 0,
          '&.MuiSelect-select': { paddingRight: 34 },
          // A person's picture is a little higher than a line of text: the field stays as high as the others.
          '& > span': { marginBlock: '-1px' },
        },
        icon: { fontSize: 20, right: 8, color: 'var(--mui-palette-text-secondary)' },
      },
    },
    // `pre-line`: a refusal that says more than one thing has a line for each.
    MuiFormHelperText: {
      styleOverrides: { root: { marginInline: 0, marginTop: 5, fontSize: '0.8125rem', whiteSpace: 'pre-line' } },
    },
    MuiCheckbox: {
      defaultProps: { size: 'small', color: 'primary' },
      styleOverrides: { root: { padding: 7, color: 'var(--mui-palette-control-hover)', [TOUCH]: { padding: 12 } } },
    },
    MuiRadio: {
      defaultProps: { size: 'small', color: 'primary' },
      styleOverrides: { root: { padding: 7, color: 'var(--mui-palette-control-hover)', [TOUCH]: { padding: 12 } } },
    },
    MuiFormControlLabel: { styleOverrides: { label: { fontSize: '0.875rem' } } },
    MuiSwitch: {
      defaultProps: { color: 'primary' },
      // Off, its track is all there is to see of it: a control's edge, where MUI's is a faint grey.
      styleOverrides: { track: { opacity: 1, backgroundColor: 'var(--mui-palette-control-border)' } },
    },
    MuiMenu: {
      defaultProps: { transitionDuration: 120 },
      styleOverrides: {
        paper: { marginTop: 6, borderRadius: 10, boxShadow: FLOAT },
        list: { padding: 5 },
      },
    },
    MuiPopover: { styleOverrides: { paper: { borderRadius: 10, boxShadow: FLOAT } } },
    MuiPickerPopper: { styleOverrides: { paper: { marginTop: 6, borderRadius: 10, boxShadow: FLOAT } } },
    MuiAutocomplete: {
      styleOverrides: {
        paper: { marginTop: 6, borderRadius: 10, boxShadow: FLOAT },
        inputRoot: {
          '&.MuiOutlinedInput-root': {
            minHeight: CONTROL,
            paddingBlock: 0,
            paddingLeft: 4,
            [TOUCH]: { minHeight: CONTROL_TOUCH },
          },
        },
      },
    },
    MuiMenuItem: {
      styleOverrides: {
        root: {
          minHeight: 34,
          borderRadius: 6,
          paddingInline: 10,
          fontSize: '0.875rem',
          gap: 10,
          [TOUCH]: { minHeight: CONTROL_TOUCH },
          // MUI's own rule for an icon in a menu is stronger than the icon's.
          '& .MuiListItemIcon-root': { minWidth: 0 },
        },
      },
    },
    MuiListItemIcon: { styleOverrides: { root: { minWidth: 0, color: 'var(--mui-palette-text-secondary)' } } },
    MuiListItemButton: {
      styleOverrides: { root: { borderRadius: 7, minHeight: 34, [TOUCH]: { minHeight: CONTROL_TOUCH } } },
    },
    MuiDialog: {
      defaultProps: { transitionDuration: 140 },
      styleOverrides: { paper: { borderRadius: 14, boxShadow: FLOAT } },
    },
    MuiBackdrop: {
      styleOverrides: { root: { '&:not(.MuiBackdrop-invisible)': { backgroundColor: 'rgb(15 18 28 / 0.38)' } } },
    },
    MuiDialogTitle: { styleOverrides: { root: { fontSize: '1.0625rem', fontWeight: 600, letterSpacing: '-0.014em' } } },
    MuiChip: {
      styleOverrides: {
        root: { height: 24, borderRadius: 6, fontSize: '0.75rem', fontWeight: 550 },
        outlined: { borderColor: 'var(--mui-palette-control-quiet)' },
        sizeSmall: { height: 20, '& .MuiChip-label': { paddingInline: 7 } },
      },
    },
    MuiBadge: {
      styleOverrides: { badge: { fontSize: '0.6875rem', fontWeight: 650, height: 17, minWidth: 17, padding: '0 4px' } },
    },
    MuiAvatar: { styleOverrides: { root: { fontSize: '0.75rem', fontWeight: 600 } } },
    MuiTooltip: {
      defaultProps: { enterDelay: 400 },
      styleOverrides: { tooltip: { fontSize: '0.75rem', fontWeight: 500, borderRadius: 6, padding: '5px 8px' } },
    },
    MuiAlert: {
      styleOverrides: { root: { borderRadius: 10, padding: '8px 14px', fontSize: '0.875rem', alignItems: 'center' } },
    },
    MuiTabs: { styleOverrides: { root: { minHeight: 40 }, indicator: { height: 2, borderRadius: 2 } } },
    MuiTab: {
      styleOverrides: {
        root: {
          minHeight: 40,
          padding: '8px 12px',
          minWidth: 0,
          fontSize: '0.875rem',
          [TOUCH]: { minHeight: CONTROL_TOUCH },
        },
      },
    },
    MuiToggleButtonGroup: { styleOverrides: { root: { backgroundColor: 'var(--mui-palette-background-paper)' } } },
    MuiToggleButton: {
      styleOverrides: {
        root: {
          minHeight: CONTROL,
          padding: '5px 12px',
          borderColor: 'var(--mui-palette-control-quiet)',
          color: 'var(--mui-palette-text-secondary)',
          '&.Mui-selected': {
            backgroundColor: 'var(--mui-palette-action-selected)',
            color: 'var(--mui-palette-primary-main)',
            // MUI's would turn it grey under the pointer, as if it weren't chosen.
            '&:hover': { backgroundColor: 'var(--mui-palette-action-selected)' },
          },
          [TOUCH]: { minHeight: CONTROL_TOUCH },
        },
        sizeSmall: { minHeight: 30, padding: '3px 9px', fontSize: '0.8125rem', [TOUCH]: { minHeight: CONTROL_TOUCH } },
      },
    },
    MuiTableCell: {
      styleOverrides: {
        root: { borderColor: 'var(--mui-palette-divider)', padding: '10px 14px', fontSize: '0.875rem' },
        head: { fontSize: '0.8125rem', fontWeight: 550, color: 'var(--mui-palette-text-secondary)', paddingBlock: 8 },
      },
    },
    MuiLinearProgress: { styleOverrides: { root: { borderRadius: 99, height: 6 } } },
    MuiSkeleton: { defaultProps: { animation: 'wave' } },
    MuiLink: { defaultProps: { underline: 'hover' } },
  },
};

/** The theme with MUI's own texts and the date pickers' in the app's language. */
export function appTheme(language: 'en' | 'de'): Theme {
  const theme = createTheme(look, ...(language === 'de' ? [deDE, pickersDe] : [enUS, pickersEn]));
  // Paper is white: the dark colours are the screen's alone, so printing falls back to the light ones, on every page
  // and whatever mode is chosen. `page.css` says the same of the browser's own colours.
  const sheets = theme.generateStyleSheets;
  theme.generateStyleSheets = () =>
    sheets().map((sheet) => ('[data-scheme="dark"]' in sheet ? { '@media screen': sheet } : sheet));
  return theme;
}
