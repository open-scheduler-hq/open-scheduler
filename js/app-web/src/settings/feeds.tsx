/**
 * Beside the list of calendar feeds (the `ics` plugin's panel, settings/panel.tsx): the calendars and timelines that
 * have "Subscribe" in their toolbar, of the products the person sees and of the workspaces without one.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { useId } from 'react';
import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';
import { nameOf } from '../plugins/load';
import { productPagePath } from '../products/addresses';
import { useShell } from '../products/shell-data';

/** The panel's id, as its plugin gives it. */
export const FEEDS_PANEL = 'ics.feeds';

/** The products' own pages with "Subscribe"; of the generic ones, each timeline and calendar has it. */
const PAGES: ReadonlySet<unknown> = new Set(['leave.calendar', 'equipment.calendar', 'planning.home']);
const VIEWS: ReadonlySet<unknown> = new Set(['timeline', 'calendar']);

const Places = styled('ul')({
  display: 'flex',
  flexWrap: 'wrap',
  gap: 8,
  margin: '8px 0 0',
  padding: 0,
  listStyle: 'none',
});

export function FeedPlaces() {
  const { t } = useI18n();
  const id = useId();
  const shell = useShell();
  // The pages' names are their plugins' texts: until those are read, there would only be their codes to show.
  if (!shell?.settled) return null;
  const places = [
    ...shell.shown.flatMap(({ product, pages }) =>
      pages
        .filter(({ delivery }) => (delivery.kind === 'generic' ? VIEWS.has(delivery.view) : PAGES.has(delivery.page)))
        .map((page) => ({
          to: productPagePath(shell.organization, product, page.id),
          text: t('app.settings.feeds.place', {
            product: nameOf(t, product.name, 'product'),
            page: nameOf(t, page.label, 'page'),
          }),
        })),
    ),
    ...shell.others.map((workspace) => ({
      to: `/o/${encodeURIComponent(shell.organization)}/w/${encodeURIComponent(workspace.id)}`,
      text: workspace.name,
    })),
  ];
  if (places.length === 0) return null;
  return (
    <Box sx={{ mt: 3 }}>
      <Typography id={id} variant="subtitle2" component="h2">
        {t('app.settings.feeds.make')}
      </Typography>
      <Places aria-labelledby={id}>
        {places.map((place) => (
          <li key={place.to}>
            <Button component={Link} to={place.to}>
              {place.text}
            </Button>
          </li>
        ))}
      </Places>
    </Box>
  );
}
