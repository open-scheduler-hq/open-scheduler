/**
 * A person's page (`/o/<id>/people/<person>`, M10 spec §4.1, §4.2): their details, which a people manager changes and a
 * planner partly; their working week; their leave allowances, where Leave is added; their account; removing them. Anyone
 * else reads what the server sends: the person themself their own private fields too. The products plugin's texts are
 * loaded, so its refusals read as sentences.
 */
import type { Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { DAYS, dayName, hoursOut, WeekEditor, weeksOf } from '../admin/week-editor';
import { problemOf, unwrap } from '../api/problems';
import type { Person, ResourceTypeOut, WeekPatternIn } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { LeaveAllowances } from '../products/leave/allowances';
import { useClients } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { AccountSection } from './account';
import { canInvite, canPlan, canWritePeople, useDirectory } from './directory';
import { PersonForm } from './person-form';
import { fieldLabel, optionText, usePersonType } from './person-type';

export function PersonPage() {
  const { t } = useI18n();
  const { org = '', person: id = '' } = useParams();
  usePlugins(org);
  const { products, app } = useClients();
  const navigate = useNavigate();
  const directory = useDirectory();
  const manage = canWritePeople(directory);
  const plan = canPlan(directory);
  const inviting = canInvite(directory);
  const type = usePersonType();
  const read = useApi(
    (signal) =>
      unwrap(products.GET('/v1/plugins/products/people/{person_id}', { params: { path: { person_id: id } }, signal })),
    [products, id],
  );
  const locations = useApi((signal) => unwrap(products.GET('/v1/plugins/products/locations', { signal })), [products]);
  const invitations = useApi(
    async (signal) =>
      inviting ? (await unwrap(app.GET('/v1/organization/people-invitations', { signal }))).items : [],
    [app, inviting],
  );
  // The person as the last answer gave them: a save's or a link's answer replaces what was read.
  const [answer, setAnswer] = useState<Person | null>(null);
  const [round, setRound] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const { translator } = useI18n();
  const person = answer?.id === id ? answer : (read.data ?? null);
  const pending = (invitations.data ?? []).find((item) => item.person_id === id) ?? null;
  const base = `/o/${encodeURIComponent(org)}`;

  if (read.problem?.code === 'products.not_a_person' || read.problem?.status === 404) {
    return (
      <Page title={t('app.people.title')}>
        <p>{t('app.people.notAPerson')}</p>
        <p>
          <Link to={`${base}/people`}>{t('app.people.backToList')}</Link>
        </p>
      </Page>
    );
  }

  const changed = (next: Person, text: string | null) => {
    setAnswer(next);
    setRound((value) => value + 1);
    setNote(text);
  };
  const remove = async () => {
    if (!person) return;
    setProblem(null);
    try {
      // Read now, not taken from the page: one not read there yet would outlive the person, and still let them join.
      const open = inviting
        ? (await unwrap(app.GET('/v1/organization/people-invitations'))).items.filter((item) => item.person_id === id)
        : [];
      for (const invitation of open) {
        try {
          await unwrap(
            app.DELETE('/v1/organization/people-invitations/{invitation_id}', {
              params: { path: { invitation_id: invitation.id } },
            }),
          );
        } catch (error) {
          if (problemOf(error).problem?.code !== 'invitation.not_found') throw error;
        }
      }
      const done = await unwrap(
        products.POST('/v1/plugins/products/people/{person_id}/remove', {
          params: { path: { person_id: person.id } },
        }),
      );
      if (done.outcome === 'deleted') {
        navigate(`${base}/people`, { state: { note: t('app.people.removed') } });
        return;
      }
      setAnswer(null);
      setNote(t('app.people.keptFormer'));
      read.reload();
      invitations.reload();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setProblem(found.problem);
    }
  };

  return (
    <Page title={person?.name ?? t('app.people.title')} className="person-page">
      <Loaded loading={read.loading && !person} problem={read.problem} reload={read.reload}>
        {person && (
          <>
            {person.former && <p className="tag">{t('app.people.former')}</p>}
            {note && (
              <p className="notice" role="status">
                {note}
              </p>
            )}
            {problem && <p role="alert">{translator.formatProblem(problem)}</p>}
            {type.data &&
              locations.data &&
              (manage || plan ? (
                <PersonForm
                  key={`${person.id}:${round}`}
                  type={type.data}
                  person={person}
                  locations={locations.data.items}
                  can={{ all: manage, planning: plan }}
                  submit={t('app.people.save')}
                  onSubmit={async (body) => {
                    const next = await unwrap(
                      products.PATCH('/v1/plugins/products/people/{person_id}', {
                        params: { path: { person_id: person.id } },
                        body,
                      }),
                    );
                    changed(next, t('app.people.saved'));
                  }}
                />
              ) : (
                <Details person={person} type={type.data} locations={locations.data.items} />
              ))}
            <WorkingWeek
              key={`week:${person.id}:${round}`}
              person={person}
              manage={manage}
              onSaved={(next) => changed(next, t('app.people.weekSaved'))}
            />
            <LeaveAllowances
              key={`leave:${person.id}:${round}`}
              person={person}
              location={locations.data?.items.find((item) => item.id === person.location_id)?.name ?? null}
            />
            {(manage || inviting) && (
              <AccountSection
                key={`account:${person.id}:${round}`}
                person={person}
                manage={manage}
                invite={inviting}
                pending={pending}
                onChanged={(next) => changed(next, null)}
                onInvitations={() => {
                  // An invitation answered meanwhile may have linked the person: read both again.
                  invitations.reload();
                  setAnswer(null);
                  read.reload();
                }}
              />
            )}
            {manage && !person.former && (
              <section className="person-remove">
                <ConfirmButton
                  label={t('app.people.remove')}
                  confirm={t('app.people.removeName', { name: person.name })}
                  question={t('app.people.removeQuestion')}
                  onConfirm={() => void remove()}
                />
              </section>
            )}
          </>
        )}
      </Loaded>
    </Page>
  );
}

/** What someone who changes nothing reads: the fields the server sent. */
function Details(props: { person: Person; type: ResourceTypeOut; locations: readonly { id: string; name: string }[] }) {
  const { t } = useI18n();
  const { person, type } = props;
  const rows = type.field_defs
    .filter((def) => def.key !== 'manager' && person.fields[def.key] !== undefined && person.fields[def.key] !== null)
    .map((def) => {
      const raw = person.fields[def.key];
      const text =
        def.key === 'location'
          ? (props.locations.find((item) => item.id === raw)?.name ?? '')
          : def.type === 'select'
            ? optionText(type, def.key, raw)
            : Array.isArray(raw)
              ? raw.map(String).join(', ')
              : typeof raw === 'object'
                ? ''
                : String(raw);
      return { key: def.key, label: fieldLabel(type, def.key, t), text };
    })
    .filter((row) => row.text !== '');
  return (
    <dl className="person-details">
      {rows.map((row) => (
        <div key={row.key}>
          <dt>{row.label}</dt>
          <dd>{row.text}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The working week: a people manager gives the person a week of their own or goes back to their location's; anyone
 * else reads the person's own week where the server sends it. Where Planning is added, everyone reads the hours a day
 * it counts for the person, which follow their week (M10 spec §7.2).
 */
function WorkingWeek(props: { person: Person; manage: boolean; onSaved(person: Person): void }) {
  const { t, tag, translator } = useI18n();
  const { products } = useClients();
  const own = props.person.weeks ?? null;
  const hours = props.person.hours_per_day ?? null;
  const [fromLocation, setFromLocation] = useState(own === null || own.length === 0);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  if (!props.manage && (own === null || own.length === 0) && hours === null) return null;

  const save = async (form: HTMLFormElement) => {
    setBusy(true);
    setProblem(null);
    try {
      const weeks: WeekPatternIn[] = fromLocation ? [] : weeksOf(new FormData(form), 'weeks');
      props.onSaved(
        await unwrap(
          products.PUT('/v1/plugins/products/people/{person_id}/weeks', {
            params: { path: { person_id: props.person.id } },
            body: { weeks },
          }),
        ),
      );
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setProblem(found.problem);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="person-week">
      <h2>{t('app.people.week')}</h2>
      {hours !== null && <p className="person-hours">{t('app.people.hoursPerDay', { hours })}</p>}
      {props.manage ? (
        <form
          className="form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void save(event.currentTarget);
          }}
        >
          <label className="checkbox">
            <input
              type="checkbox"
              checked={fromLocation}
              onChange={(event) => setFromLocation(event.currentTarget.checked)}
            />
            {t('app.people.locationWeek')}
          </label>
          {!fromLocation && <WeekEditor name="weeks" defaultValue={own ?? []} />}
          {problem && <p role="alert">{translator.formatProblem(problem)}</p>}
          <div className="form-actions">
            <button type="submit" className="button primary" disabled={busy}>
              {t('app.people.saveWeek')}
            </button>
          </div>
        </form>
      ) : own !== null && own.length > 0 ? (
        <ul>
          {own.flatMap((week, index) =>
            DAYS.filter((day) => (week.days?.[day] ?? []).length > 0).map((day) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a week's place is its key.
              <li key={`${index}:${day}`}>
                {week.from ? `${t('app.people.weekFrom', { from: week.from })} ` : ''}
                {dayName(tag, DAYS.indexOf(day))}:{' '}
                {(week.days?.[day] ?? []).map((hours) => `${hours.start}–${hoursOut(hours.end)}`).join(', ')}
              </li>
            )),
          )}
        </ul>
      ) : null}
    </section>
  );
}
