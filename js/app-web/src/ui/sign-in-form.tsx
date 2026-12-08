/**
 * Signing in with a password, and its second factor (part F plan, Task 6): the sign-in page asks for the second
 * factor on its own page; the invitation page asks for it in place, so its code stays where it is.
 */
import type { components } from '../api/app-schema';
import { unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Field } from './field';
import { Form } from './form';
import { SecondFactorFields, secondFactorOf } from './second-factor-fields';

export type SignedInOut = components['schemas']['SignedInOut'];

/** A wrong second factor is about the field that holds it. */
export const SECOND_FACTOR_FIELDS = { 'second_factor.invalid': ['code', 'recovery_code'] } as const;

export function SignInForm(props: {
  onSignedIn(answer: SignedInOut): Promise<void>;
  /** The account has a second factor: ask for it. */
  onSecondFactor(): void;
  email?: string | undefined;
}) {
  const { t } = useI18n();
  const { app } = useClients();

  async function signIn(data: FormData) {
    const answer = await unwrap(
      app.POST('/v1/auth/login', {
        body: { email: String(data.get('email') ?? ''), password: String(data.get('password') ?? '') },
      }),
    );
    if (answer.status === 'second_factor') props.onSecondFactor();
    else await props.onSignedIn(answer);
  }

  return (
    <Form onSubmit={signIn} submit={t('app.signIn.submit')}>
      <Field
        name="email"
        type="email"
        label={t('app.signIn.email')}
        autoComplete="username"
        defaultValue={props.email}
        required
      />
      <Field
        name="password"
        type="password"
        label={t('app.signIn.password')}
        autoComplete="current-password"
        required
      />
    </Form>
  );
}

/** The second step of a sign-in with a second factor. `onExpired`: the sign-in waited too long. */
export function SecondFactorForm(props: { onSignedIn(answer: SignedInOut): Promise<void>; onExpired(): void }) {
  const { t } = useI18n();
  const { app } = useClients();

  async function send(data: FormData) {
    const answer = await unwrap(app.POST('/v1/auth/login/second-factor', { body: secondFactorOf(data) }));
    await props.onSignedIn(answer);
  }

  return (
    <Form
      onSubmit={send}
      submit={t('app.secondFactor.submit')}
      codeFields={SECOND_FACTOR_FIELDS}
      onProblem={(problem) => {
        if (problem.code === 'second_factor.expired') props.onExpired();
      }}
    >
      <p>{t('app.secondFactor.text')}</p>
      <SecondFactorFields />
    </Form>
  );
}
