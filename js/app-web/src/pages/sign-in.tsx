/**
 * `/sign-in`: email and password, the identity providers, and why a provider's sign-in came back refused
 * (`?oidc_error=`, `provider_error`). `next` is read through `safeNext` only (Review Focus 1).
 */
import { Link, useNavigate, useSearchParams } from 'react-router';
import { appMessages } from '../i18n';
import { useI18n } from '../i18n/provider';
import { safeNext } from '../routing/next';
import { useSession } from '../session/session';
import { Page } from '../ui/page';
import { type SignedInOut, SignInForm } from '../ui/sign-in-form';

/** The text of a problem a provider's sign-in came back with: only the app's own codes, else the general one. */
export function oidcErrorText(code: string | null, t: (key: string) => string): string | null {
  if (code === null) return null;
  const known = !code.startsWith('app.') && Object.hasOwn(appMessages.en, code);
  return t(known ? code : 'oidc.failed');
}

/** A provider's own error word (`access_denied`): shown as it is only when it looks like one. */
export function providerReason(value: string | null): string | null {
  return value && /^[\w.-]{1,64}$/.test(value) ? value : null;
}

export function SignIn() {
  const { t } = useI18n();
  const { status, signedIn } = useSession();
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const next = safeNext(search.get('next'));
  const failed = oidcErrorText(search.get('oidc_error'), t);
  const reason = providerReason(search.get('provider_error'));
  const withNext = (path: string) => (next === '/' ? path : `${path}?${new URLSearchParams({ next })}`);

  async function done(answer: SignedInOut) {
    await signedIn(answer);
    navigate(next, { replace: true });
  }

  return (
    <Page title={t('app.signIn.title')} className="narrow">
      {failed && (
        <div className="notice problem" role="status">
          <p>{failed}</p>
          {reason && <p>{t('app.signIn.providerSaid', { reason })}</p>}
        </div>
      )}
      <SignInForm onSignedIn={done} onSecondFactor={() => navigate(withNext('/sign-in/second-factor'))} />
      {status.providers.length > 0 && (
        <section className="providers" aria-label={t('app.signIn.providers')}>
          <p className="or">{t('app.signIn.or')}</p>
          {status.providers.map((provider) => (
            <a
              key={provider.slug}
              className="button provider"
              href={`/api/app/v1/auth/oidc/${encodeURIComponent(provider.slug)}/start?${new URLSearchParams({ next })}`}
            >
              {t('app.signIn.with', { provider: provider.name })}
            </a>
          ))}
        </section>
      )}
      <ul className="link-list plain">
        <li>
          <Link to="/forgot-password">{t('app.signIn.forgot')}</Link>
        </li>
        {status.sign_up && (
          <li>
            <Link to={withNext('/sign-up')}>{t('app.signIn.signUp')}</Link>
          </li>
        )}
      </ul>
    </Page>
  );
}
