/**
 * The Schedule's open roles (M10 spec §7.1, §7.2): those who may arrange them add one by its name, rename and remove
 * one (the server refuses a role with allocations to come, and says why); planners also swap a person in. A role has
 * no hours of its own: it works the plan's day, which the section says. Nobody else sees them here, and nothing says
 * the engine's words.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { components } from '../src/api/products-schema';
import { usePlugins } from '../src/plugins/load';
import { usePlanning } from '../src/products/planning/data';
import { OpenRoles } from '../src/products/planning/open-roles';
import { PlanningWords } from '../src/products/planning/words';
import { sent } from './admin';
import { type Handler, json, refused } from './fake-api';
import {
  expectPlanningWords,
  MEMBER,
  OPEN_ROLE,
  PLAN_STATE,
  PLANNER,
  PLANNING_WORKSPACE,
  type PlanningOut,
  planningWorld,
} from './planning';
import { renderTree } from './render';

type RoleOut = components['schemas']['open_scheduler_products__planning__roles__RoleOut'];

const ROLES = '/api/v1/plugins/products/planning/roles';
const DESIGNER: RoleOut = PLAN_STATE.roles[0] as RoleOut;
const CLOSED: RoleOut = { id: 'r-tester', name: 'Old tester', capacity: 6, active_until: '2027-01-31', node_id: null };
/** A role whose hours an admin changed under Advanced: unlike the plan's day, so they show. */
const SHORT: RoleOut = { id: 'r-qa', name: 'QA tester', capacity: 6, active_until: null, node_id: 'n-r-qa' };

/** The open roles as the Schedule shows them, under Planning's words, once the plan is read. */
function Roles() {
  const plan = usePlanning('a', PLANNING_WORKSPACE);
  const [swapping, setSwapping] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // The plugins' texts: the server's refusals say their sentences.
  const plugins = usePlugins('a');
  if (!plan.data || !plugins.ready) return <p>reading</p>;
  return (
    <PlanningWords>
      {/* `main`, as on the page: the focus goes to a row in it. */}
      <main>
        <OpenRoles
          data={plan.data}
          reload={plan.reload}
          adding={adding}
          onAdding={setAdding}
          swapping={swapping}
          onSwapping={setSwapping}
        />
      </main>
    </PlanningWords>
  );
}

/** Planning's world whose open roles the routes change: `plan.roles` is what the next read of the plan answers. */
function rolesWorld(
  options: {
    held?: string[];
    can?: Partial<PlanningOut['can']>;
    language?: 'en' | 'de';
    roles?: RoleOut[];
    more?: Record<string, Handler>;
  } = {},
) {
  const plan: Partial<PlanningOut> = { roles: options.roles ?? [DESIGNER, CLOSED] };
  const world = planningWorld({
    held: options.held ?? PLANNER,
    language: options.language,
    can: options.can,
    plan,
    more: {
      [`POST ${ROLES}`]: (request) => {
        const body = request.body as { name: string };
        const made = {
          id: 'r-new',
          name: body.name,
          capacity: 8,
          active_until: null,
          node_id: 'n-new',
        };
        plan.roles = [...(plan.roles ?? []), made];
        return json(made, 201);
      },
      [`PATCH ${ROLES}/{role_id}`]: (request) => {
        const body = request.body as { name?: string };
        const found = (plan.roles ?? []).find((role) => role.id === request.params.role_id);
        if (!found) return refused(404, 'products.not_a_role');
        const changed = { ...found, ...body };
        plan.roles = (plan.roles ?? []).map((role) => (role.id === found.id ? changed : role));
        return json(changed);
      },
      [`DELETE ${ROLES}/{role_id}`]: (request) => {
        plan.roles = (plan.roles ?? []).filter((role) => role.id !== request.params.role_id);
        return new Response(null, { status: 204 });
      },
      ...options.more,
    },
  });
  return { world, plan };
}

const section = async () => within(await screen.findByRole('region', { name: 'Open roles' }));

/** The list entry of the role `name`. */
const entry = async (name: string) => {
  const roles = await section();
  return within((await roles.findByText(name, { selector: '.planning-role-name' })).closest('li') as HTMLElement);
};

const roleNames = (roles: ReturnType<typeof within>) =>
  roles.queryAllByText(/./, { selector: '.planning-role-name' }).map((item: HTMLElement) => item.textContent);

/** The dialog that adds a role. */
const adding = async () => {
  fireEvent.click((await section()).getByRole('button', { name: 'Add an open role' }));
  return within(await screen.findByRole('dialog', { name: 'Add an open role' }));
};
const editing = async () => {
  fireEvent.click((await entry('Senior designer')).getByRole('button', { name: 'Edit' }));
  return within(await screen.findByRole('dialog', { name: 'Edit Senior designer' }));
};

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('the open roles', () => {
  it('lists the open roles, not the closed ones, and says they work the plan’s day', async () => {
    renderTree('/o/a/planning', rolesWorld().world, <Roles />);
    const roles = await section();
    expect(roleNames(roles)).toEqual(['Senior designer']);
    expect(roles.getByText('Open roles work 8 h a day, the plan’s working day.')).toBeTruthy();
    // The plan's day isn't said again at each role.
    expect((await entry('Senior designer')).queryByText('8 h a day')).toBeNull();
    expect(roles.queryByText('Old tester')).toBeNull();
  });

  it('says the hours of a role whose day isn’t the plan’s', async () => {
    renderTree('/o/a/planning', rolesWorld({ roles: [DESIGNER, SHORT] }).world, <Roles />);
    expect((await entry('QA tester')).getByText('6 h a day')).toBeTruthy();
    expect((await entry('Senior designer')).queryByText(/h a day/)).toBeNull();
  });

  it('says when there are none', async () => {
    renderTree('/o/a/planning', rolesWorld({ roles: [CLOSED] }).world, <Roles />);
    expect(await (await section()).findByText('No open roles.')).toBeTruthy();
  });

  it('adds an open role by its name alone', async () => {
    const { world } = rolesWorld();
    renderTree('/o/a/planning', world, <Roles />);
    const roles = await section();
    const form = await adding();
    expect(form.queryByLabelText('Hours a day')).toBeNull();
    fireEvent.change(form.getByLabelText('Name'), { target: { value: '  QA engineer ' } });
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    expect(await roles.findByText('Added: QA engineer.')).toBeTruthy();
    expect(sent(world.requests, 'POST', ROLES).map((request) => request.body)).toEqual([{ name: 'QA engineer' }]);
    await waitFor(() => expect(roleNames(roles)).toEqual(['Senior designer', 'QA engineer']));
    // The dialog is gone, and the focus on the new role.
    expect(screen.queryByRole('dialog')).toBeNull();
    const row = (await entry('QA engineer')).getByRole('button', { name: 'Swap in a person' });
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  it('says at the name that it’s missing, and sends nothing', async () => {
    const { world } = rolesWorld();
    renderTree('/o/a/planning', world, <Roles />);
    const form = await adding();
    fireEvent.change(form.getByLabelText('Name'), { target: { value: '   ' } });
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(form.getByLabelText('Name').getAttribute('aria-invalid')).toBe('true'));
    expect(form.getByText('Enter a name.')).toBeTruthy();
    expect(sent(world.requests, 'POST', ROLES)).toEqual([]);
  });

  it('shows a refusal of the server at its field', async () => {
    const { world } = rolesWorld({
      more: {
        [`POST ${ROLES}`]: () =>
          refused(422, 'validation_failed', {
            errors: [{ code: 'value.invalid', path: ['body', 'name'], params: {} }],
          }),
      },
    });
    renderTree('/o/a/planning', world, <Roles />);
    const form = await adding();
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'QA' } });
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(form.getByLabelText('Name').getAttribute('aria-invalid')).toBe('true'));
  });

  it('renames a role', async () => {
    const { world } = rolesWorld();
    renderTree('/o/a/planning', world, <Roles />);
    const roles = await section();
    const form = await editing();
    expect((form.getByLabelText('Name') as HTMLInputElement).value).toBe('Senior designer');
    expect(form.queryByLabelText('Hours a day')).toBeNull();
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Lead designer' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    expect(await roles.findByText('Saved: Lead designer.')).toBeTruthy();
    expect(sent(world.requests, 'PATCH', `${ROLES}/${OPEN_ROLE.id}`).map((request) => request.body)).toEqual([
      { name: 'Lead designer' },
    ]);
    await waitFor(() => expect(roleNames(roles)).toEqual(['Lead designer']));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes the edit dialog on Cancel without a request', async () => {
    const { world } = rolesWorld();
    renderTree('/o/a/planning', world, <Roles />);
    fireEvent.click((await editing()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent(world.requests, 'PATCH', `${ROLES}/${OPEN_ROLE.id}`)).toEqual([]);
  });

  it('removes a role after one question', async () => {
    const { world } = rolesWorld();
    renderTree('/o/a/planning', world, <Roles />);
    const row = await entry('Senior designer');
    fireEvent.click(row.getByRole('button', { name: 'Remove' }));
    expect(row.getByText('Its past allocations stay in the plan.')).toBeTruthy();
    fireEvent.click(row.getByRole('button', { name: 'Yes, remove it' }));
    const roles = await section();
    expect(await roles.findByText('Removed: Senior designer.')).toBeTruthy();
    expect(sent(world.requests, 'DELETE', `${ROLES}/${OPEN_ROLE.id}`)).toHaveLength(1);
    expect(await roles.findByText('No open roles.')).toBeTruthy();
  });

  it('says why a role with allocations to come stays', async () => {
    const { world } = rolesWorld({
      more: {
        [`DELETE ${ROLES}/{role_id}`]: () => refused(409, 'products.role_in_use', { params: { allocations: 2 } }),
      },
    });
    renderTree('/o/a/planning', world, <Roles />);
    const row = await entry('Senior designer');
    fireEvent.click(row.getByRole('button', { name: 'Remove' }));
    fireEvent.click(row.getByRole('button', { name: 'Yes, remove it' }));
    const alert = await (await section()).findByRole('alert');
    expect(alert.textContent).toBe(
      'This open role still has 2 allocations to come. Give them to a person first, or remove them.',
    );
    expect(roleNames(await section())).toEqual(['Senior designer']);
  });

  it('shows a team member nothing here', async () => {
    renderTree('/o/a/planning', rolesWorld({ held: MEMBER }).world, <Roles />);
    await waitFor(() => expect(screen.queryByText('reading')).toBeNull());
    expect(screen.queryByRole('region', { name: 'Open roles' })).toBeNull();
    expect(screen.queryByText('Senior designer')).toBeNull();
  });

  it('lets someone who arranges People’s teams add, edit and remove, but not swap', async () => {
    renderTree('/o/a/planning', rolesWorld({ held: MEMBER, can: { roles: true } }).world, <Roles />);
    const row = await entry('Senior designer');
    expect(row.getByRole('button', { name: 'Edit' })).toBeTruthy();
    expect(row.getByRole('button', { name: 'Remove' })).toBeTruthy();
    expect(row.queryByRole('button', { name: 'Swap in a person' })).toBeNull();
    expect((await section()).getByRole('button', { name: 'Add an open role' })).toBeTruthy();
  });

  it('offers a planner to swap a person in', async () => {
    renderTree('/o/a/planning', rolesWorld().world, <Roles />);
    fireEvent.click((await entry('Senior designer')).getByRole('button', { name: 'Swap in a person' }));
    expect(await screen.findByRole('dialog', { name: 'Swap a person into Senior designer' })).toBeTruthy();
  });
});

describe('Planning’s words', () => {
  const NAMES = {
    en: { region: 'Open roles', edit: 'Edit', remove: 'Remove', yes: 'Yes, remove it', cancel: 'Cancel' },
    de: {
      region: 'Offene Stellen',
      edit: 'Bearbeiten',
      remove: 'Entfernen',
      yes: 'Ja, entfernen',
      cancel: 'Abbrechen',
    },
  } as const;

  it.each(['en', 'de'] as const)('says none of the engine’s words (%s)', async (language) => {
    const names = NAMES[language];
    const { world } = rolesWorld({
      language,
      more: {
        [`DELETE ${ROLES}/{role_id}`]: () => refused(409, 'products.role_in_use', { params: { allocations: 1 } }),
      },
    });
    renderTree('/o/a/planning', world, <Roles />);
    const roles = within(await screen.findByRole('region', { name: names.region }));
    const row = within((await roles.findByText('Senior designer')).closest('li') as HTMLElement);
    fireEvent.click(row.getByRole('button', { name: names.edit }));
    const dialog = within(await screen.findByRole('dialog'));
    expectPlanningWords(document.body, language);
    fireEvent.click(dialog.getByRole('button', { name: names.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(row.getByRole('button', { name: names.remove }));
    expectPlanningWords(document.body, language);
    fireEvent.click(row.getByRole('button', { name: names.yes }));
    expect(await roles.findByRole('alert')).toBeTruthy();
    expectPlanningWords(document.body, language);
  });
});
