/**
 * `/invitation#code=…`: who invites whom to what; the invited person accepts when signed in,
 * signs up with it (which accepts it) or signs in (with the second factor in place, so the code stays here) and
 * accepts. Signed in as someone else, the page says so and offers to sign out, staying here.
 */
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { components } from '../api/app-schema';
import { problemOf, unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useCapturedCode } from '../routing/use-code';
import { useClients, useSession } from '../session/session';
import { Field } from '../ui/field';
import { Form } from '../ui/form';
import { Page } from '../ui/page';
import { SecondFactorForm, type SignedInOut, SignInForm } from '../ui/sign-in-form';
import { LinkEnded, SignOutHere } from './emailed';

type InvitationOut = components['schemas']['InvitationOut'];

/** The button that changes the form for the other: its text begins where the fields do. */
const OTHER_WAY = { justifySelf: 'start', ml: -1.25 };

export function Invitation() {
  const { t, translator } = useI18n();
  const { session, signedIn, reload } = useSession();
  const { app } = useClients();
  const navigate = useNavigate();
  const code = useCapturedCode();
  const [invitation, setInvitation] = useState<InvitationOut | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [way, setWay] = useState<'sign-up' | 'sign-in' | 'second-factor'>('sign-up');
  const inspected = useRef(false);

  useEffect(() => {
    if (!code || inspected.current) return;
    inspected.current = true;
    unwrap(app.POST('/v1/invitations/inspect', { body: { code } })).then(setInvitation, (error: unknown) => {
      const found = problemOf(error);
      if (!found.handled) setProblem(found.problem);
    });
  }, [app, code]);

  async function accept() {
    if (!code) return;
    const accepted = await unwrap(app.POST('/v1/invitations/accept', { body: { code } }));
    await reload();
    navigate(`/o/${encodeURIComponent(accepted.organization_id)}`, { replace: true });
  }

  async function signedInThenAccept(answer: SignedInOut) {
    await signedIn(answer);
    await accept();
  }

  async function signUp(data: FormData) {
    if (!code || !invitation) return;
    const text = (name: string) => String(data.get(name) ?? '');
    const answer = await unwrap(
      app.POST('/v1/auth/sign-up', {
        body: { name: text('name'), email: invitation.email, password: text('password'), invitation: code },
      }),
    );
    if (answer.status !== 'signed_in') return;
    await signedIn(answer); // the sign-up accepted the invitation
    navigate('/', { replace: true });
  }

  let body: ReactNode = <p aria-busy="true">{t('app.loading')}</p>;
  if (!code) body = <LinkEnded />;
  else if (problem) {
    body = <LinkEnded problem={translator.formatProblem(problem)} />;
  } else if (invitation) {
    const mine = session && session.user.email.toLowerCase() === invitation.email.toLowerCase();
    body = (
      <>
        <Typography variant="subtitle1" component="p">
          {invitation.invited_by
            ? t('app.invitation.from', { inviter: invitation.invited_by, organization: invitation.organization_name })
            : t('app.invitation.anonymous', { organization: invitation.organization_name })}
        </Typography>
        <p>{t('app.invitation.for', { email: invitation.email })}</p>
        {session && mine && <AcceptForm onAccept={accept} />}
        {session && !mine && (
          <SignOutHere text={t('app.invitation.mismatch', { current: session.user.email, email: invitation.email })} />
        )}
        {!session && way === 'sign-up' && (
          <>
            <Form onSubmit={signUp} submit={t('app.invitation.join')}>
              <Field name="email" type="email" label={t('app.signIn.email')} value={invitation.email} readOnly />
              <Field name="name" label={t('app.signUp.name')} autoComplete="name" required maxLength={100} />
              <Field
                name="password"
                type="password"
                label={t('app.signIn.password')}
                hint={t('app.password.hint')}
                autoComplete="new-password"
                required
                minLength={10}
              />
            </Form>
            <Button variant="text" color="primary" onClick={() => setWay('sign-in')} sx={OTHER_WAY}>
              {t('app.invitation.haveAccount')}
            </Button>
          </>
        )}
        {!session && way === 'sign-in' && (
          <>
            <SignInForm
              email={invitation.email}
              onSignedIn={signedInThenAccept}
              onSecondFactor={() => setWay('second-factor')}
            />
            <Button variant="text" color="primary" onClick={() => setWay('sign-up')} sx={OTHER_WAY}>
              {t('app.invitation.newAccount')}
            </Button>
          </>
        )}
        {!session && way === 'second-factor' && (
          <SecondFactorForm onSignedIn={signedInThenAccept} onExpired={() => setWay('sign-in')} />
        )}
      </>
    );
  }

  return (
    <Page title={t('app.invitation.title')} card>
      {body}
    </Page>
  );
}

function AcceptForm(props: { onAccept(): Promise<void> }) {
  const { t } = useI18n();
  return (
    <Form onSubmit={props.onAccept} submit={t('app.invitation.accept')}>
      {null}
    </Form>
  );
}
