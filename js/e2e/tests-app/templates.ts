/**
 * The template packs' workspaces for the e2e specs (M8 spec §8.5). The setup project applied
 * the three templates in English through the setup screen; this applies each again in German through the API (the
 * people and things are shared, so they are reused), makes the packs' people's accounts, links them to sample rows,
 * fills the fields the packs leave empty (`manager`, a row for Zeno; `qualified`, `responsible`), gives the microscope a picture and
 * hands out the roles. Once per run, guarded by a seed file as `writeSeed` does; a retry reads it back.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Api, addDays, every, invite, type Person, person, readSeed, signedIn } from './api';
import type { Language } from './texts';

export type Pack = 'vacation' | 'equipment' | 'staffing';
export const PACKS: readonly Pack[] = ['vacation', 'equipment', 'staffing'];
/** The template each pack is (M10 spec §13). */
export const PACK_IDS: Readonly<Record<Pack, string>> = {
  vacation: 'products.leave',
  equipment: 'products.equipment',
  staffing: 'products.planning',
};

/** The workspaces' names, as the setup screen lists the templates. */
export const TEMPLATE_NAMES: Record<Language, readonly string[]> = {
  en: ['Vacation and absence', 'Equipment booking', 'Project staffing'],
  de: ['Urlaub und Abwesenheit', 'Gerätebuchung', 'Projektplanung'],
};

/**
 * The packs' people, apart from `PEOPLE`: Yara requests leave (she is Anna Schmidt's row), Zeno is her manager, Bea is
 * HR (Approver of the vacation workspaces), Cyrus is a teammate (Ben Okafor's row), Flora is qualified on the
 * microscope and staff (Approver of the equipment workspaces), Gus is its responsible, Hugo plans (Planner of the
 * staffing workspaces).
 */
export const CAST = {
  yara: person('Yara'),
  zeno: person('Zeno'),
  bea: person('Bea'),
  cyrus: person('Cyrus'),
  flora: person('Flora'),
  gus: person('Gus'),
  hugo: person('Hugo'),
} as const satisfies Record<string, Person>;
export type Cast = keyof typeof CAST;

/** The sample rows the cast is linked to, and the things the specs use, by external id. */
export const ROWS = {
  yara: 'products.person.anna',
  cyrus: 'products.person.ben',
  chiara: 'products.person.chiara',
  david: 'products.person.david',
  hannah: 'products.person.hannah',
  microscope: 'products.equipment.microscope',
} as const;

export interface TemplatesSeed {
  readonly organization: string;
  readonly workspaces: Record<Language, Record<Pack, string>>;
  readonly users: Record<Cast, string>;
  /** Every resource of the organization with an external id, by it. */
  readonly resources: Record<string, string>;
  /** The people's working week (`products.working_week`). */
  readonly calendar: string;
}

/** A 1 × 1 PNG. */
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const SEED = () => join(process.env.OS_APP_E2E_DATA ?? '.', 'templates-seed.json');

interface Named {
  id: string;
  name: string;
  external_id: string | null;
}

/** The packs' instance, made the first time a spec asks. */
export async function templatesSeed(): Promise<TemplatesSeed> {
  if (existsSync(SEED())) return JSON.parse(readFileSync(SEED(), 'utf8')) as TemplatesSeed;
  const organization = readSeed().organization;
  const alice = await signedIn(person('Alice'));

  // English from the setup screen; German now, in the browser's zone the specs run in (UTC).
  const listed = await every<Named>(alice, '/workspaces?limit=100', organization);
  const english = Object.fromEntries(
    PACKS.map((pack, index) => {
      const found = listed.find((workspace) => workspace.name === TEMPLATE_NAMES.en[index]);
      if (!found) throw new Error(`no workspace "${TEMPLATE_NAMES.en[index]}": did the setup apply the templates?`);
      return [pack, found.id];
    }),
  ) as Record<Pack, string>;
  const german = {} as Record<Pack, string>;
  for (const pack of PACKS) {
    const applied = await alice.library<{ workspace: { id: string } }>(
      'POST',
      '/templates/apply',
      { template: PACK_IDS[pack], locale: 'de', samples: true, parameters: { time_zone: 'UTC' } },
      organization,
    );
    german[pack] = applied.workspace.id;
  }

  const resources = Object.fromEntries(
    (await every<Named>(alice, '/resources?limit=1000', organization))
      .filter((resource) => resource.external_id)
      .map((resource) => [resource.external_id, resource.id]),
  ) as Record<string, string>;
  const calendar = (await every<Named>(alice, '/calendars?limit=100', organization)).find(
    (found) => found.external_id === 'products.working_week',
  );
  if (!calendar) throw new Error('no calendar products.working_week');

  const users = {} as Record<Cast, string>;
  for (const [key, who] of Object.entries(CAST) as [Cast, Person][])
    users[key] = await invite(alice, organization, who);

  const principal = (who: Cast) => [{ kind: 'user', id: users[who] }];
  // A manager is a person (M10 spec §4.1): Zeno gets a row of the Person type, his account, which the stage asks.
  const personType = (await every<Named>(alice, '/resource-types?limit=100', organization)).find(
    (found) => found.external_id === 'products.person',
  );
  if (!personType) throw new Error('no resource type products.person');
  const zeno = await alice.library<{ id: string }>(
    'POST',
    '/resources',
    { resource_type_id: personType.id, name: CAST.zeno.name, user_id: users.zeno },
    organization,
  );
  await patchResource(alice, organization, need(resources, ROWS.yara), {
    user_id: users.yara,
    fields: { manager: zeno.id },
  });
  await patchResource(alice, organization, need(resources, ROWS.cyrus), {
    user_id: users.cyrus,
    fields: { manager: zeno.id },
  });
  const picture = await alice.library<{ id: string }>('POST', '/files', PNG, organization);
  await patchResource(alice, organization, need(resources, ROWS.microscope), {
    fields: { qualified: principal('flora'), responsible: principal('gus'), image: picture.id },
  });

  const roles = await alice.library<{ id: string; preset: string | null }[]>(
    'POST',
    '/roles/presets',
    undefined,
    organization,
  );
  const preset = (name: string) => {
    const found = roles.find((role) => role.preset === name);
    if (!found) throw new Error(`no ${name} preset`);
    return found.id;
  };
  const give = async (who: Cast, role: string, pack: Pack) => {
    for (const workspaces of [english, german]) {
      await alice.library(
        'POST',
        '/role-assignments',
        { role_id: preset(role), principal: { kind: 'user', id: users[who] }, workspace_id: workspaces[pack] },
        organization,
      );
    }
  };
  await give('bea', 'approver', 'vacation');
  await give('flora', 'approver', 'equipment');
  await give('hugo', 'planner', 'staffing');
  await alice.request.dispose();

  const seed: TemplatesSeed = {
    organization,
    workspaces: { en: english, de: german },
    users,
    resources,
    calendar: calendar.id,
  };
  writeFileSync(SEED(), JSON.stringify(seed));
  return seed;
}

function need(resources: Record<string, string>, key: string): string {
  const id = resources[key];
  if (!id) throw new Error(`no resource ${key}`);
  return id;
}

/** The resource `external` names, in `seed`. */
export function resourceOf(seed: TemplatesSeed, external: string): string {
  return need(seed.resources, external);
}

/** Changes a resource, its `fields` merged into the ones it has. */
async function patchResource(
  alice: Api,
  organization: string,
  id: string,
  change: { user_id?: string; fields?: Record<string, unknown> },
): Promise<void> {
  const before = await alice.library<{ fields: Record<string, unknown> }>(
    'GET',
    `/resources/${id}`,
    undefined,
    organization,
  );
  await alice.library(
    'PATCH',
    `/resources/${id}`,
    { ...change, ...(change.fields ? { fields: { ...before.fields, ...change.fields } } : {}) },
    organization,
  );
}

/** Each project's first week to try, so two projects seldom look at the same weeks. */
const SLOTS: Record<string, number> = { chromium: 0, german: 3, phone: 6 };

/**
 * A Monday (`YYYY-MM-DD`) whose Monday to Friday are all working days of the people's calendar, in one calendar year,
 * outside the turn of the year (the vacation pack's blocked period), and free of bookings on `resources` in every
 * workspace: `from` to `to` weeks out. A week another project or an earlier try booked isn't free, so each takes its own.
 */
export async function freeWeek(
  api: Api,
  seed: TemplatesSeed,
  options: { project: string; resources: readonly string[]; from: number; to: number },
): Promise<string> {
  const now = new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const thisMonday = addDays(today.toISOString().slice(0, 10), -((today.getUTCDay() + 6) % 7));
  const span = options.to - options.from + 1;
  for (let tried = 0; tried < span; tried += 1) {
    const week = options.from + (((SLOTS[options.project] ?? 0) + tried) % span);
    const monday = addDays(thisMonday, week * 7);
    const friday = addDays(monday, 4);
    if (monday.slice(0, 4) !== friday.slice(0, 4)) continue;
    const [month, day] = [Number(monday.slice(5, 7)), Number(monday.slice(8, 10))];
    if ((month === 12 && day >= 15) || (month === 1 && day <= 3)) continue;
    if (!(await workingWeek(api, seed, monday))) continue;
    if (await booked(api, seed.organization, options.resources, monday, addDays(monday, 5))) continue;
    return monday;
  }
  throw new Error(`no free working week ${options.from}–${options.to} weeks out`);
}

async function workingWeek(api: Api, seed: TemplatesSeed, monday: string): Promise<boolean> {
  const answer = await api.library<{ working: { start: string }[] }>(
    'GET',
    `/calendars/${seed.calendar}/working-time?from=${monday}T00:00:00Z&to=${addDays(monday, 5)}T00:00:00Z`,
    undefined,
    seed.organization,
  );
  return new Set(answer.working.map((interval) => interval.start.slice(0, 10))).size === 5;
}

/** Whether any of `resources` has a booking (not cancelled or declined) in [`from`, `to`): dates or instants. */
export async function booked(
  api: Api,
  organization: string,
  resources: readonly string[],
  from: string,
  to: string,
): Promise<boolean> {
  for (const resource of resources) {
    const found = await every<{ status: string }>(
      api,
      `/bookings?resource_id=${resource}&from=${instant(from)}&to=${instant(to)}&limit=100`,
      organization,
    );
    if (found.some((booking) => booking.status === 'requested' || booking.status === 'confirmed')) return true;
  }
  return false;
}

/** A date as its midnight in UTC; an instant as it is. */
function instant(when: string): string {
  return when.includes('T') ? when : `${when}T00:00:00Z`;
}
