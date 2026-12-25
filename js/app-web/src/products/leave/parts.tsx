/** What Leave's pages draw alike: a leave type's colour, a line that explains, and an entry. */
import Box from '@mui/material/Box';
import type { Theme } from '@mui/material/styles';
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
