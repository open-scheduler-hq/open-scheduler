import Chip from '@mui/material/Chip';

/** A word on a tint of its colour, as the bookings' own states are (`StatusChip`); without a tone, on grey. */
export function Tag(props: { tone?: 'success' | 'warning' | 'error' | 'primary'; children: string }) {
  const { tone } = props;
  return (
    <Chip
      size="small"
      label={props.children}
      sx={(theme) => {
        const { palette } = theme.vars ?? theme;
        return tone
          ? {
              backgroundColor: `color-mix(in srgb, ${palette[tone].main} 14%, transparent)`,
              color: `color-mix(in srgb, ${palette[tone].main} 65%, ${palette.text.primary})`,
            }
          : {};
      }}
    />
  );
}
