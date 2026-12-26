import Chip from '@mui/material/Chip';
import type { ReactElement } from 'react';

/**
 * A short word that says what something is, or how it stands: grey, or in the colour of its tone on a tint of it.
 * `strong`: in the full colour, for what someone must act on now. `wrap`: in a narrow place a long one takes a second
 * line rather than losing its end.
 */
export function Tag(props: {
  tone?: 'success' | 'warning' | 'error' | 'primary';
  strong?: boolean;
  wrap?: boolean;
  icon?: ReactElement;
  children: string;
}) {
  const { tone, strong = false } = props;
  return (
    <Chip
      component="span"
      size="small"
      label={props.children}
      {...(props.icon ? { icon: props.icon } : {})}
      {...(tone && strong ? { color: tone } : {})}
      sx={(theme) => {
        const { palette } = theme.vars ?? theme;
        const wraps = props.wrap
          ? { height: 'auto', minHeight: 20, '& .MuiChip-label': { whiteSpace: 'normal', py: '1px' } }
          : {};
        if (!tone || strong) return wraps;
        const color = `color-mix(in srgb, ${palette[tone].main} 65%, ${palette.text.primary})`;
        return {
          ...wraps,
          backgroundColor: `color-mix(in srgb, ${palette[tone].main} 14%, transparent)`,
          color,
          '& .MuiChip-icon': { color },
        };
      }}
    />
  );
}
