/**
 * `/verify-email#code=…`: confirms the address, once (StrictMode's second effect included). Only the account's own
 * session may: without it, the page signs in to the account in place (with the second factor in place too), the code
 * kept in memory here, and confirms then; signed in as another account, it says so and offers to sign out, staying
 * here. A provider's sign-in leaves the page, so the code can't come along: that person opens the link again.
 */
import type { Problem } from '@open-scheduler/core';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useCapturedCode } from '../routing/use-code';
import { useClients, useSession } from '../session/session';
import { Page } from '../ui/page';
import { SecondFactorForm, type SignedInOut, SignInForm } from '../ui/sign-in-form';
import { LinkEnded } from './emailed';

export function VerifyEmail() {
  const { t, translator } = useI18n();
  const { session, status, reload, signedIn, signOut } = useSession();
  const { app } = useClients();
  const code = useCapturedCode();
  const [result, setResult] = useState<'working' | 'done' | Problem>(code ? 'working' : 'done');
  const [way, setWay] = useState<'sign-in' | 'second-factor'>('sign-in');
  const [signOutFailed, setSignOutFailed] = useState(false);
  const sent = useRef(false);
  const hasSession = session !== null;

  useEffect(() => {
    if (!code || sent.current) return;
    sent.current = true;
    unwrap(app.POST('/v1/auth/verify-email', { body: { code } })).then(
      () => {
        setResult('done');
        if (hasSession) void reload(); // the session's `email_verified`
      },
      (error: unknown) => {
        const found = problemOf(error);
        if (!found.handled) setResult(found.problem);
      },
    );
  }, [app, code, reload, hasSession]);

  /** Signed in to the account here: the same code again, now with its session. */
  async function signedInThenVerify(answer: SignedInOut) {
    await signedIn(answer);
    if (!code) return;
    try {
      await unwrap(app.POST('/v1/auth/verify-email', { body: { code } }));
      setResult('done');
      void reload();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setResult(found.problem);
    }
  }

  async function out() {
    setSignOutFailed(false);
    setSignOutFailed(!(await signOut({ stay: true })));
  }

  let body: ReactNode;
  if (!code) body = <LinkEnded />;
  else if (result === 'working') body = <p aria-busy="true">{t('app.verify.working')}</p>;
  else if (result === 'done') {
    body = (
      <>
        <p role="status">{t('app.verify.done')}</p>
        <p>
          <Link to="/">{t('app.verify.continue')}</Link>
        </p>
      </>
    );
  } else if (result.code === 'verification.sign_in_required') {
    body = (
      <>
        {session ? (
          <>
            <p>{t('app.verify.otherAccount', { current: session.user.email })}</p>
            <button type="button" className="button" onClick={() => void out()}>
              {t('app.invitation.signOut')}
            </button>
            {signOutFailed && (
              <p className="notice problem" role="alert">
                {t('app.shell.signOutFailed')}
              </p>
            )}
          </>
        ) : way === 'sign-in' ? (
          <>
            <p>{t('app.verify.signIn')}</p>
            <SignInForm onSignedIn={signedInThenVerify} onSecondFactor={() => setWay('second-factor')} />
            {status.providers.length > 0 && (
              <section className="providers" aria-label={t('app.signIn.providers')}>
                <p>{t('app.verify.noPassword')}</p>
                {status.providers.map((provider) => (
                  <a
                    key={provider.slug}
                    className="button provider"
                    href={`/api/app/v1/auth/oidc/${encodeURIComponent(provider.slug)}/start?${new URLSearchParams({ next: '/' })}`}
                  >
                    {t('app.signIn.with', { provider: provider.name })}
                  </a>
                ))}
              </section>
            )}
          </>
        ) : (
          <SecondFactorForm onSignedIn={signedInThenVerify} onExpired={() => setWay('sign-in')} />
        )}
        <p>{t('app.verify.notYours')}</p>
        <p>
          <Link to="/forgot-password">{t('app.signIn.forgot')}</Link>
        </p>
      </>
    );
  } else if (result.code === 'code.invalid') {
    body = (
      <>
        <LinkEnded />
        <p>
          <Link to="/settings/profile">{t('app.verify.newLink')}</Link>
        </p>
      </>
    );
  } else body = <p role="alert">{translator.formatProblem(result)}</p>;

  return (
    <Page title={t('app.verify.title')} className="narrow">
      {body}
    </Page>
  );
}
