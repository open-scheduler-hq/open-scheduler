/**
 * The identity providers one can sign in with, a button each. Each is a link that leaves the app, for the server to go
 * on to the provider; `next` is the page to come back to. Nothing where the installation has none.
 */
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import { styled } from '@mui/material/styles';
import { useI18n } from '../i18n/provider';
import { useSession } from '../session/session';

const Section = styled('section')({ display: 'grid', gap: 10, '& > p': { margin: '0 0 4px' } });

/** `note` says when to use them; without one, they are the other way to do what stands above. */
export function Providers(props: { next: string; note?: string }) {
  const { t } = useI18n();
  const { status } = useSession();
  if (status.providers.length === 0) return null;
  const back = new URLSearchParams({ next: props.next });
  return (
    <Section aria-label={t('app.signIn.providers')}>
      {props.note ? (
        <p>{props.note}</p>
      ) : (
        <Divider component="p" role="none" sx={{ color: 'text.secondary', fontSize: '0.8125rem' }}>
          {t('app.signIn.or')}
        </Divider>
      )}
      {status.providers.map((provider) => (
        <Button
          key={provider.slug}
          component="a"
          href={`/api/app/v1/auth/oidc/${encodeURIComponent(provider.slug)}/start?${back}`}
          sx={{ textAlign: 'center' }}
        >
          {t('app.signIn.with', { provider: provider.name })}
        </Button>
      ))}
    </Section>
  );
}
