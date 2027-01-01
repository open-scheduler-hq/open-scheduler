import type { Problem, Translator } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { ApiProblem, fieldErrors } from '../src/api/problems';
import { placeErrors } from '../src/ui/form';

/** A translator that shows what it was asked for. */
const translator = {
  locale: 'en',
  language: 'en',
  timeZone: undefined,
  t: (code: string) => `text of ${code}`,
  formatProblem: (problem: Problem) => `problem ${problem.code}`,
} satisfies Translator;

function validation(errors: { code: string; path: (string | number)[] }[]): Problem {
  return {
    status: 422,
    title: '',
    code: 'validation_failed',
    detail: '',
    params: {},
    errors: errors.map((item) => ({ ...item, params: {} })),
  };
}

describe('fieldErrors', () => {
  it("gives each field of the body its own text, and no summary when they're all fields", () => {
    const result = fieldErrors(
      validation([
        { code: 'email.invalid', path: ['body', 'email'] },
        { code: 'password.too_short', path: ['body', 'password'] },
      ]),
      translator,
    );
    expect(result).toEqual({
      fields: { email: 'text of email.invalid', password: 'text of password.too_short' },
      summary: null,
      missing: new Set(),
    });
  });

  it('puts an error with no field in the summary, and two errors of one field together', () => {
    const result = fieldErrors(
      validation([
        { code: 'value.missing', path: ['body'] },
        { code: 'value.invalid', path: [] },
        { code: 'email.invalid', path: ['body', 'email'] },
        { code: 'email.taken', path: ['body', 'email'] },
        { code: 'value.too_long', path: ['body', 'fields', 'serial'] },
      ]),
      translator,
    );
    expect(result.fields).toEqual({
      email: 'text of email.invalid\ntext of email.taken',
      'fields.serial': 'text of value.too_long',
    });
    expect(result.summary).toBe('text of value.missing\ntext of value.invalid');
  });

  it("takes a field's path with or without the body's prefix, as the server writes either", () => {
    const result = fieldErrors(
      validation([
        { code: 'value.invalid', path: ['invitation_days'] },
        { code: 'oidc.slug_taken', path: ['body', 'slug'] },
        { code: 'value.invalid', path: ['permissions', 2] },
        { code: 'domain.invalid', path: ['body', 'auto_join_domains', 1] },
      ]),
      translator,
    );
    expect(result).toEqual({
      fields: {
        invitation_days: 'text of value.invalid',
        slug: 'text of oidc.slug_taken',
        'permissions.2': 'text of value.invalid',
        'auto_join_domains.1': 'text of domain.invalid',
      },
      summary: null,
      missing: new Set(),
    });
  });

  it("gives any other problem's text as the summary", () => {
    const problem: Problem = { status: 409, title: '', code: 'email.taken', detail: '', params: {} };
    expect(fieldErrors(problem, translator)).toEqual({
      fields: {},
      summary: 'problem email.taken',
      missing: new Set(),
    });
  });
});

describe('ApiProblem', () => {
  it('carries the problem and its detail as the message', () => {
    const error = new ApiProblem({ status: 404, title: '', code: 'not_found', detail: 'Nothing here.', params: {} });
    expect(error).toBeInstanceOf(Error);
    expect(error.problem.code).toBe('not_found');
    expect(error.message).toBe('Nothing here.');
    expect(error.handled).toBe(false);
  });
});

describe('the texts of what a form shows', () => {
  it('stand at the nearest field it shows, each on a line of its own', () => {
    const texts = {
      fields: { 'domains.0': 'First thing.', 'domains.1': 'Second thing.', name: 'A name.', 'kept.a': 'Elsewhere.' },
      summary: 'In all.',
    };
    expect(placeErrors(texts, (name) => ['domains', 'name'].includes(name))).toEqual({
      fields: { domains: 'First thing.\nSecond thing.', name: 'A name.' },
      summary: 'In all.\nElsewhere.',
    });
  });
});
