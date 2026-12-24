/** One shared part (`src/ui`) on its own, in the app's language, zone and theme; or in a form that says what it sends. */
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { ApiProblem } from '../src/api/problems';
import { I18nProvider } from '../src/i18n/provider';
import { AppTheme } from '../src/theme/provider';
import { Form } from '../src/ui/form';

export function part(node: ReactNode, options: { tag?: string; zone?: string } = {}): ReactNode {
  return (
    <MemoryRouter>
      <I18nProvider tag={options.tag ?? 'en-US'} timeZone={options.zone ?? 'Europe/Berlin'}>
        <AppTheme>{node}</AppTheme>
      </I18nProvider>
    </MemoryRouter>
  );
}

export function renderPart(node: ReactNode, options: { tag?: string; zone?: string } = {}) {
  const result = render(part(node, options));
  return { ...result, again: (next: ReactNode) => result.rerender(part(next, options)) };
}

/** The server's refusal of one field ("“Name” is required."). */
export function refusal(field: string): ApiProblem {
  return new ApiProblem({
    title: 'Unprocessable',
    status: 422,
    code: 'validation_failed',
    detail: 'Refused',
    params: {},
    errors: [{ path: field.split('.'), code: 'field.required', params: { field: 'It' } }],
  });
}

/** Its text in English. */
export const REFUSED = '“It” is required.';

/** `children` in a form with "Save": `sent` holds what each press sent; `refuse` answers with a problem instead. */
export function renderForm(
  children: ReactNode,
  options: { tag?: string; zone?: string; refuse?: () => ApiProblem | null } = {},
) {
  const sent: Record<string, string>[] = [];
  const node = (inside: ReactNode) => (
    <Form
      submit="Save"
      onSubmit={async (data) => {
        sent.push(Object.fromEntries([...data].map(([name, value]) => [name, String(value)])));
        const problem = options.refuse?.();
        if (problem) throw problem;
      }}
    >
      {inside}
    </Form>
  );
  const result = renderPart(node(children), options);
  return {
    ...result,
    again: (next: ReactNode) => result.again(node(next)),
    sent,
    save: () => fireEvent.click(screen.getByRole('button', { name: 'Save' })),
  };
}

/** What a field is described by, as a screen reader says it: its hint, its refusal. */
export function described(field: HTMLElement): string {
  const ids = field.getAttribute('aria-describedby')?.split(/\s+/) ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent ?? `missing ${id}`).join(' | ');
}
