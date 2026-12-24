/**
 * An assistant through MCP (M9 spec §5, done when 14 and 15). Alice turns MCP on for her
 * organization and makes an API token; with it, as an MCP client would, she initializes, lists her workspaces, finds a
 * free day on her row and proposes it. Nothing is booked until she opens the proposal's link and saves it; then the
 * proposal is gone. A read-only token can't propose; with MCP off, the route refuses. No AI key is needed for any of it.
 */
import { type APIRequestContext, request as playwright } from '@playwright/test';
import { addDays, asPerson, PEOPLE, readSeed, seedWorkspace } from './api';
import { expect, test } from './fixtures';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
const APP = `http://127.0.0.1:${process.env.OS_APP_E2E_PORT}`;
const MCP = '/api/v1/plugins/ai/mcp';
// Alice's row is shared by her workspaces, so each run looks at its own month in the year after next (a rerun finds
// other free days): the other specs book in the coming weeks, which may be next year's.
const FROM = addDays(`${new Date().getUTCFullYear() + 2}-01-01`, Math.floor(Date.now() / 1000) % 300);

interface ToolResult {
  isError: boolean;
  structuredContent: Record<string, unknown>;
}

/** An MCP client with `token`: JSON-RPC over POST, as the reference client sends it. */
async function client(token: string) {
  const request: APIRequestContext = await playwright.newContext({
    baseURL: APP,
    extraHTTPHeaders: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' },
  });
  let id = 0;
  const rpc = async (method: string, params: unknown) => {
    id += 1;
    return request.post(MCP, { data: { jsonrpc: '2.0', id, method, params } });
  };
  const call = async (name: string, args: Record<string, unknown>): Promise<ToolResult> => {
    const response = await rpc('tools/call', { name, arguments: args });
    expect(response.status(), await response.text()).toBe(200);
    return ((await response.json()) as { result: ToolResult }).result;
  };
  return { request, rpc, call };
}

const INITIALIZE = {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'e2e', version: '1' },
};

test.describe.configure({ mode: 'serial' });

test('an assistant finds a free day and proposes it; Alice opens the link and saves it', async ({ page }) => {
  test.slow();
  const organization = readSeed().organization;
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  await alice.library('PUT', '/plugins/ai/settings', { mcp: true }, organization);
  const seeded = await seedWorkspace(alice, organization, `MCP ${Date.now()}`, null, { approval: 'none' });
  const made = await alice.app<{ token: string }>('POST', '/me/tokens', {
    name: `Assistant ${Date.now()}`,
    organization_id: organization,
  });
  const assistant = await client(made.token);

  const hello = await assistant.rpc('initialize', INITIALIZE);
  expect(hello.status(), await hello.text()).toBe(200);
  expect(((await hello.json()) as { result: { protocolVersion: string } }).result.protocolVersion).toBe('2025-06-18');

  const listed = await assistant.call('list_workspaces', {});
  const workspaces = listed.structuredContent.workspaces as { id: string; may: string[] }[];
  expect(workspaces.find((w) => w.id === seeded.workspace.id)?.may).toContain('book');

  const free = await assistant.call('find_free_time', {
    workspace_id: seeded.workspace.id,
    resource_ids: [seeded.resources.alice],
    from: FROM,
    to: addDays(FROM, 30),
    length: 'P1D',
    booking_type_id: seeded.vacation,
  });
  expect(free.isError, JSON.stringify(free.structuredContent)).toBe(false);
  const [slot] = free.structuredContent.slots as { start: string; end: string }[];
  if (!slot) throw new Error('no free day');
  const day = slot.start.slice(0, 10);

  const proposed = await assistant.call('propose_booking', {
    workspace_id: seeded.workspace.id,
    booking_type: seeded.vacation,
    resources: [{ id: seeded.resources.alice }],
    start: day,
    end: day,
  });
  expect(proposed.isError, JSON.stringify(proposed.structuredContent)).toBe(false);
  const { link, proposal_id: proposal } = proposed.structuredContent as { link: string; proposal_id: string };
  expect(link).toBe(`${APP}/o/${organization}/w/${seeded.workspace.id}?proposal=${proposal}`);
  const bookings = async () =>
    (
      await alice.library<{ items: { id: string }[] }>(
        'GET',
        `/bookings?workspace_id=${seeded.workspace.id}&from=${FROM}T00:00:00Z&to=${addDays(FROM, 31)}T00:00:00Z`,
        undefined,
        organization,
      )
    ).items;
  expect(await bookings()).toHaveLength(0); // proposed, not booked

  await page.goto(link);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(t('app.proposal.intro'), { exact: true })).toBeVisible({ timeout: 30_000 });
  const written = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/bookings' &&
      !new URL(response.url()).searchParams.has('dry_run'),
  );
  await dialog.locator('os-booking-form').locator('[name="save"]').click();
  const response = await written;
  expect(response.status(), await response.text()).toBe(201);
  const booking = (await response.json()) as { start: string; end: string };
  expect([booking.start, booking.end]).toEqual([`${day}T00:00:00Z`, `${addDays(day, 1)}T00:00:00Z`]);
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/o/${organization}/w/${seeded.workspace.id}$`));

  await page.goto(`/o/${organization}/my`);
  await expect(page.getByRole('heading', { level: 1, name: t('app.my.title') })).toBeVisible();
  const open = await alice.library<{ items: { id: string }[] }>(
    'GET',
    '/plugins/ai/proposals',
    undefined,
    organization,
  );
  expect(open.items.map((item) => item.id)).not.toContain(proposal);
  await assistant.request.dispose();
});

test('a read-only token never proposes, and with MCP off the route refuses', async ({ page }) => {
  const organization = readSeed().organization;
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  await alice.library('PUT', '/plugins/ai/settings', { mcp: true }, organization);
  const made = await alice.app<{ token: string }>('POST', '/me/tokens', {
    name: `Reader ${Date.now()}`,
    organization_id: organization,
    read_only: true,
  });
  const reader = await client(made.token);
  const tools = await reader.rpc('tools/list', {});
  expect(tools.status()).toBe(200);
  const names = ((await tools.json()) as { result: { tools: { name: string }[] } }).result.tools.map((x) => x.name);
  expect(names).not.toContain('propose_booking');
  const refused = await reader.call('propose_cancellation', { booking_id: '00000000-0000-0000-0000-000000000001' });
  expect(refused.isError).toBe(true);
  expect((refused.structuredContent.error as { code: string }).code).toBe('ai.mcp_read_only');

  await alice.library('PUT', '/plugins/ai/settings', { mcp: false }, organization);
  const off = await reader.rpc('initialize', INITIALIZE);
  expect(off.status()).toBe(403);
  await reader.request.dispose();
});
