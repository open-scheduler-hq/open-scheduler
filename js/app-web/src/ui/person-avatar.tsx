/** A person's initials before their name. */
import Avatar from '@mui/material/Avatar';

/**
 * "FW" for Felix Wagner, and for felix.wagner@example.com: the first and the last name's first letters. A double name
 * ("Müller-Lüdenscheidt") is one name.
 */
export function initials(name: string): string {
  const parts = name
    .replace(/@.*/, '')
    .split(/[\s._]+/)
    .filter(Boolean);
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
        const { primary, text } = (theme.vars ?? theme).palette;
        return {
          width: size,
          height: size,
          fontSize: size * 0.38,
          bgcolor: `color-mix(in srgb, ${primary.main} 14%, transparent)`,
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
