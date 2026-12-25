/** What Leave's pages draw alike: a leave type's colour, a person's picture, a line that explains, and an entry. */
import Avatar from '@mui/material/Avatar';
import Box from '@mui/material/Box';
import { styled, type Theme } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { ReactNode } from 'react';

/** The colours as the page's variables: they change with light and dark by themselves. */
export const paletteOf = (theme: Theme) => (theme.vars ?? theme).palette;

/** `percent` of `color` over whatever is behind it: one tint for light and dark. */
export const tint = (color: string, percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;

/** A leave type's colour as text that stays readable on its own tint, light and dark. */
export const typeText = (color: string) => (theme: Theme) =>
  `color-mix(in srgb, ${color} 55%, ${paletteOf(theme).text.primary})`;

export function TypeDot(props: { color: string | undefined; size?: number }) {
  const { color, size = 10 } = props;
  return (
    <Box
      component="span"
      aria-hidden="true"
      sx={{
        display: 'inline-block',
        flex: 'none',
        width: size,
        height: size,
        borderRadius: '50%',
        bgcolor: color ?? 'text.disabled',
      }}
    />
  );
}

/** "Felix Wagner" → "FW": the first and the last name's first letters. */
export function initials(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  const ends = parts.length > 1 ? [parts[0], parts.at(-1)] : parts;
  // By code points: a letter outside the basic plane stays whole.
  return ends
    .map((part) => [...(part ?? '')][0] ?? '')
    .join('')
    .toUpperCase();
}

/**
 * A person's initials in a circle. Only drawn (`content`), not in the page's text: their name stands beside it, and
 * what is copied or searched there is the name alone.
 */
export function PersonAvatar(props: { name: string; size?: number }) {
  const { name, size = 36 } = props;
  return (
    <Avatar
      aria-hidden="true"
      data-initials={initials(name)}
      sx={(theme) => {
        const { primary, text } = paletteOf(theme);
        return {
          width: size,
          height: size,
          fontSize: size * 0.38,
          bgcolor: tint(primary.main, 14),
          color: `color-mix(in srgb, ${primary.main} 70%, ${text.primary})`,
          '&::before': { content: 'attr(data-initials)' },
        };
      }}
    >
      {/* Without a child MUI would draw a person's silhouette. */}
      <span />
    </Avatar>
  );
}

/** A place in a card with nothing in it: a sign, what isn't there, and what to do. */
export function Quiet(props: { icon: ReactNode; title: string; text?: string; action?: ReactNode; dense?: boolean }) {
  return (
    <Box sx={{ display: 'grid', justifyItems: 'center', gap: 1, px: 3, py: props.dense ? 3 : 6, textAlign: 'center' }}>
      <Box
        aria-hidden="true"
        sx={(theme) => ({
          display: 'grid',
          placeItems: 'center',
          width: 48,
          height: 48,
          borderRadius: '50%',
          color: 'primary.main',
          bgcolor: tint(paletteOf(theme).primary.main, 10),
        })}
      >
        {props.icon}
      </Box>
      <Typography variant="subtitle1" component="p">
        {props.title}
      </Typography>
      {props.text && (
        <Typography variant="body2" sx={{ color: 'text.secondary', maxWidth: '34ch' }}>
          {props.text}
        </Typography>
      )}
      {props.action && <Box sx={{ mt: 1 }}>{props.action}</Box>}
    </Box>
  );
}

/** What there is to know about what stands over it, smaller and quieter; with a `role`, empty until it has to speak. */
export function Hint(props: { role?: 'status'; children: ReactNode }) {
  return (
    <Typography
      variant="body2"
      role={props.role}
      sx={{ color: 'text.secondary', overflowWrap: 'anywhere', '&:empty': { display: props.role ? 'block' : 'none' } }}
    >
      {props.children}
    </Typography>
  );
}

/** What a line of a list (`Rows`) is about; its actions stand beside it, at the right. */
export const EntryText = styled('div')({ flex: '1 1 16rem', minWidth: 0, display: 'grid', gap: 2 });

/** An entry's name, in a line of a list. */
export function EntryName(props: { color?: string; children: ReactNode }) {
  return (
    <Typography
      variant="subtitle1"
      component="h3"
      sx={{ display: 'flex', alignItems: 'center', gap: 1, overflowWrap: 'anywhere' }}
    >
      {props.color && <TypeDot color={props.color} />}
      {props.children}
    </Typography>
  );
}

/** What takes a line's whole width: the form that edits it, or why it was refused. */
export const Wide = styled('div')({ flexBasis: '100%', minWidth: 0, marginTop: 8 });
