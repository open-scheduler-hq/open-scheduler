/** The signed-in person as `GET /me` answers, and their linked providers. */
export function me(overrides: Record<string, unknown> = {}) {
  return {
    id: 'u-alice',
    email: 'alice@x.example',
    display_name: 'Alice',
    locale: 'en',
    time_zone: null,
    email_verified: true,
    created_at: '2026-01-01T00:00:00Z',
    totp: false,
    has_password: true,
    ...overrides,
  };
}

export const IDENTITY = {
  id: 'i-1',
  provider: 'example-id',
  name: 'Example ID',
  email: 'alice@x.example',
  created_at: '2026-01-01T00:00:00Z',
  last_used_at: '2026-12-01T00:00:00Z',
};
