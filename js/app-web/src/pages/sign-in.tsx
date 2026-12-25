/**
 * `/sign-in`: email and password, the identity providers, and why a provider's sign-in came back refused
 * (`?oidc_error=`, `provider_error`). `next` is read through `safeNext` only.
 */
import { useNavigate, useSearchParams } from 'react-router';
import { appMessages } from '../i18n';
import { useI18n } from '../i18n/provider';
import { safeNext } from '../routing/next';
import { useSession } from '../session/session';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { PageLinks } from '../ui/page-links';
import { Providers } from '../ui/providers';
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
    <Page title={t('app.signIn.title')} card>
      {failed && (
        <Notice kind="error" role="status">
          <p>{failed}</p>
          {reason && <p>{t('app.signIn.providerSaid', { reason })}</p>}
        </Notice>
      )}
      <SignInForm onSignedIn={done} onSecondFactor={() => navigate(withNext('/sign-in/second-factor'))} />
      <Providers next={next} />
      <PageLinks
        links={[
          { to: '/forgot-password', text: t('app.signIn.forgot') },
          ...(status.sign_up ? [{ to: withNext('/sign-up'), text: t('app.signIn.signUp') }] : []),
        ]}
      />
    </Page>
  );
}
