/**
 * The last nightly check (M10 spec §4.1), for people managers: when it ran and what it repaired, each repair in words,
 * naming the person when the list shows them.
 */
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { keyOrText } from '../plugins/load';
import { useClients } from '../session/session';
import { Loaded } from '../ui/loaded';
import { Lines, Part } from './parts';

/** The repairs the check names a person in; the others are about a product's tree, the Person type or a location. */
const ABOUT_A_PERSON = new Set([
  'products.location_default',
  'products.calendar_linked',
  'products.active_until',
  'products.calendar_made',
  'products.calendar_parent',
  'products.node_moved',
  'products.node_removed',
  'products.node_made',
]);

export function LastCheck(props: { names: ReadonlyMap<string, string> }) {
  const { t, tag } = useI18n();
  const { products } = useClients();
  const check = useApi((signal) => unwrap(products.GET('/v1/plugins/products/people/check', { signal })), [products]);
  const ranAt = typeof check.data?.ran_at === 'string' ? check.data.ran_at : null;
  const repaired = check.data?.repaired ?? [];
  const text = (code: string, resource: string | null | undefined) => {
    const sentence = keyOrText(t, `app.people.check.code.${code.replace(/^products\./, '')}`, code);
    if (!ABOUT_A_PERSON.has(code)) return sentence;
    const name = (resource && props.names.get(resource)) || t('app.people.check.someone');
    return t('app.people.check.about', { name, what: sentence });
  };
  return (
    <Part aria-labelledby="people-check">
      <Typography variant="h2" id="people-check" sx={{ mb: 1 }}>
        {t('app.people.check.title')}
      </Typography>
      <Loaded loading={check.loading} problem={check.problem} reload={check.reload}>
        {ranAt === null ? (
          <p>{t('app.people.check.never')}</p>
        ) : (
          <Box sx={{ color: 'text.secondary', '& > p': { my: 0.5 } }}>
            <p>
              {t('app.people.check.ranAt', {
                when: new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ranAt)),
              })}
            </p>
            {repaired.length === 0 ? (
              <p>{t('app.people.check.nothing')}</p>
            ) : (
              <Lines>
                {repaired.map((item, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a report's lines have no key of their own.
                  <li key={index}>{text(item.code ?? '', item.resource_id)}</li>
                ))}
              </Lines>
            )}
          </Box>
        )}
      </Loaded>
    </Part>
  );
}
