/**
 * A new workspace (`/o/<id>/admin/workspaces/new`; part H1 plan, Tasks 7 and 8, decision 9): it starts empty (name,
 * time zone, description), from an installed template, or from a template file read in the browser and described by
 * the server in the UI's language. A template's parameters are custom fields under `parameters`; its sample bookings
 * come too unless unticked. "Check" applies it as a dry run and shows what would be made and each warning; "Create"
 * applies it and opens the new workspace. A problem in the template itself reads with its place in the document.
 */
import { useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiProblem, problemOf, unwrap } from '../api/problems';
import type { TemplateAppliedOut, TemplateDescriptionOut, TemplateSummaryOut, TemplateWarningOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { browserZone, localeRegion, type Place, placeValues } from '../pages/place-defaults';
import { useClients } from '../session/session';
import { CheckboxField, Field, SelectField, TextAreaField } from '../ui/field';
import { Form, useFormState } from '../ui/form';
import { Page } from '../ui/page';
import { CustomFields, type CustomFieldsHandle } from './custom-fields';
import { useFocusLater } from './list';
import { formProblem } from './refusal';
import { TimeZoneField } from './time-zone';

export type StartFrom = 'empty' | 'installed' | 'file';

type Path = readonly (string | number)[];

/** Where in the template document `path` (a validation item's) points, or null when it isn't inside the document. */
function inDocument(path: Path): (string | number)[] | null {
  const field = path[0] === 'body' ? path.slice(1) : path;
  return field[0] === 'template' && field.length > 1 ? field.slice(1) : null;
}

function EmptyWorkspace() {
  const { t } = useI18n();
  const { library } = useClients();
  const { org = '' } = useParams();
  const navigate = useNavigate();

  const create = async (data: FormData) => {
    const text = (name: string) => String(data.get(name) ?? '').trim();
    const workspace = await unwrap(
      library.POST('/v1/workspaces', {
        body: { name: text('name'), time_zone: text('time_zone'), description: text('description') || null },
      }),
    );
    navigate(`/o/${org}/admin/workspaces/${workspace.id}`);
  };

  return (
    <Form onSubmit={create} submit={t('app.adminWorkspaces.create')}>
      <Field name="name" label={t('app.adminWorkspaces.name')} required autoComplete="off" />
      <TimeZoneField name="time_zone" label={t('app.adminWorkspaces.timeZone')} />
      <TextAreaField name="description" label={t('app.adminWorkspaces.description')} rows={2} />
    </Form>
  );
}

/** The template file's field: what reading or describing it found wrong, or the form's refusal at it. */
function TemplateFile(props: { problem: string | null; onPick(file: File | undefined): void }) {
  const { t } = useI18n();
  const { errors } = useFormState();
  const id = useId();
  const error = props.problem ?? errors.template_file;
  return (
    <div className="field">
      <label htmlFor={id}>{t('app.adminWorkspaces.file')}</label>
      <p id={`${id}-hint`} className="field-hint">
        {t('app.adminWorkspaces.fileHint')}
      </p>
      <input
        id={id}
        type="file"
        name="template_file"
        accept=".json,application/json"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`}
        onChange={(event) => props.onPick(event.currentTarget.files?.[0])}
      />
      {error && (
        <p id={`${id}-error`} className="field-error" role={props.problem ? 'alert' : undefined}>
          {error}
        </p>
      )}
    </div>
  );
}

function Warnings(props: { warnings: readonly TemplateWarningOut[] }) {
  const { t, translator } = useI18n();
  if (props.warnings.length === 0) return null;
  return (
    <>
      <h3>{t('app.adminWorkspaces.warnings')}</h3>
      <ul className="template-warnings">
        {props.warnings.map((warning) => (
          <li key={JSON.stringify([warning.code, warning.path, warning.params])}>
            {translator.t(warning.code, warning.params, warning.path)} <code>{warning.path.join('.')}</code>
            {warning.left_out && (
              <>
                {' '}
                <strong>{t('app.adminWorkspaces.leftOut')}</strong>
              </>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * The values a template's parameters start with (M8 part G decisions 1 and 4): its defaults, then the browser's zone
 * and the UI locale's country where it takes them.
 */
function prefilled(shown: TemplateSummaryOut | TemplateDescriptionOut | undefined | null, place: Place) {
  if (!shown) return {};
  const keys = shown.parameters.map((parameter) => parameter.key);
  return { ...(shown.defaults ?? {}), ...placeValues(keys, place) };
}

function TemplateWorkspace(props: { from: 'installed' | 'file'; templates: readonly TemplateSummaryOut[] }) {
  const { t, translator, tag } = useI18n();
  const { library } = useClients();
  const { org = '' } = useParams();
  const navigate = useNavigate();
  const later = useFocusLater();
  const [chosen, setChosen] = useState(props.templates[0]?.id ?? '');
  const [document, setDocument] = useState<Record<string, unknown> | null>(null);
  const [described, setDescribed] = useState<TemplateDescriptionOut | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [checked, setChecked] = useState<TemplateAppliedOut | null>(null);
  const handle = useRef<CustomFieldsHandle>(null);
  const picks = useRef(0);
  const result = useRef<HTMLParagraphElement>(null);
  const shown = props.from === 'installed' ? props.templates.find((item) => item.id === chosen) : described;
  const countries = useApi((signal) => unwrap(library.GET('/v1/holidays/countries', { signal })), [library]);
  const place = useMemo<Place>(
    () => ({
      zone: browserZone(),
      region: localeRegion(tag),
      countries: new Set((countries.data ?? []).map((country) => country.code)),
    }),
    [countries.data, tag],
  );
  const values = useMemo(() => prefilled(shown, place), [shown, place]);

  /** Each item's text, the template's with its place in the document. */
  const placed = (problem: ApiProblem['problem']): string =>
    problem.errors?.length
      ? problem.errors
          .map((item) => {
            const text = translator.t(item.code, item.params ?? {}, item.path);
            const where = inDocument(item.path);
            return where ? t('app.adminWorkspaces.atPath', { where: where.join('.'), text }) : text;
          })
          .join(' ')
      : translator.formatProblem(problem);

  const pick = async (file: File | undefined) => {
    picks.current += 1;
    const round = picks.current;
    setChecked(null);
    setDocument(null);
    setDescribed(null);
    setFileProblem(null);
    if (!file) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      if (round === picks.current) setFileProblem(t('app.adminWorkspaces.notJson'));
      return;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      if (round === picks.current) setFileProblem(t('app.adminWorkspaces.notObject'));
      return;
    }
    const template = parsed as Record<string, unknown>;
    try {
      const answer = await unwrap(library.POST('/v1/templates/describe', { body: { template, locale: tag } }));
      if (round !== picks.current) return;
      setDocument(template);
      setDescribed(answer);
    } catch (error) {
      const found = problemOf(error);
      if (round === picks.current && !found.handled) setFileProblem(placed(found.problem));
    }
  };

  // "Check" is the form's other submit button: the button that sent it says which, so a click the form drops while
  // busy leaves nothing behind (review I3).
  const apply = async (data: FormData, submitter: HTMLElement | null) => {
    const dry = submitter?.dataset.check === 'true';
    setChecked(null);
    let template: string | Record<string, unknown>;
    if (props.from === 'installed') {
      template = chosen;
    } else {
      if (!document) throw formProblem([{ path: ['template_file'], code: 'app.adminWorkspaces.chooseFile' }]);
      template = document;
    }
    let answer: TemplateAppliedOut;
    try {
      answer = await unwrap(
        library.POST('/v1/templates/apply', {
          body: {
            template,
            // A prefilled value cleared is null: the template's default doesn't come back (decision 1).
            parameters: {
              ...Object.fromEntries(Object.keys(values).map((key) => [key, null])),
              ...(handle.current?.read() ?? {}),
            },
            samples: data.get('samples') === 'on',
            locale: tag,
            dry_run: dry,
          },
        }),
      );
    } catch (error) {
      // A problem inside the document has no field here: the summary says where it is.
      if (error instanceof ApiProblem && error.problem.errors?.some((item) => inDocument(item.path))) {
        throw new ApiProblem(
          {
            ...error.problem,
            errors: error.problem.errors.map((item) => {
              const where = inDocument(item.path);
              return where
                ? {
                    code: 'app.adminWorkspaces.atPath',
                    params: { where: where.join('.'), text: translator.t(item.code, item.params ?? {}, item.path) },
                    path: [],
                  }
                : item;
            }),
          },
          error.handled,
        );
      }
      throw error;
    }
    if (dry) {
      setChecked(answer);
      later(() => result.current?.focus());
      return;
    }
    navigate(`/o/${org}/admin/workspaces/${answer.workspace.id}`);
  };

  return (
    <Form
      onSubmit={apply}
      submit={t('app.adminWorkspaces.create')}
      actions={
        <button type="submit" className="button" data-check="true">
          {t('app.adminWorkspaces.check')}
        </button>
      }
    >
      {props.from === 'installed' ? (
        <SelectField
          name="template"
          label={t('app.adminWorkspaces.template')}
          options={props.templates.map((item) => ({ value: item.id, label: item.name }))}
          value={chosen}
          onChange={(event) => {
            setChosen(event.currentTarget.value);
            setChecked(null);
          }}
        />
      ) : (
        <TemplateFile problem={fileProblem} onPick={(file) => void pick(file)} />
      )}
      {shown && (
        <>
          {props.from === 'file' && <h3>{shown.name}</h3>}
          {shown.description && <p className="field-hint">{shown.description}</p>}
          {shown.parameters.length > 0 && !countries.loading && (
            <>
              <h3>{t('app.adminWorkspaces.parameters')}</h3>
              <CustomFields
                key={props.from === 'installed' ? chosen : `file-${picks.current}`}
                defs={shown.parameters}
                values={values}
                name="parameters"
                handle={handle}
              />
            </>
          )}
        </>
      )}
      <CheckboxField name="samples" label={t('app.adminWorkspaces.samples')} defaultChecked />
      {checked && (
        <div className="template-check">
          <p ref={result} tabIndex={-1} role="status">
            {t('app.adminWorkspaces.wouldCreate', { name: checked.workspace.name })}
          </p>
          <Warnings warnings={checked.warnings} />
        </div>
      )}
    </Form>
  );
}

export function NewWorkspacePage() {
  const { t, translator, tag } = useI18n();
  const { library } = useClients();
  const { org = '' } = useParams();
  const [from, setFrom] = useState<StartFrom>('empty');
  const templates = useApi(
    (signal) => unwrap(library.GET('/v1/templates', { params: { query: { locale: tag } }, signal })),
    [library, tag],
  );
  const installed = templates.data ?? [];
  const choices: StartFrom[] = ['empty', 'installed', 'file'];

  return (
    <Page title={t('app.adminWorkspaces.new')}>
      <p>
        <Link to={`/o/${org}/admin/workspaces`}>{t('app.adminWorkspaces.all')}</Link>
      </p>
      <fieldset className="field field-group">
        <legend>{t('app.adminWorkspaces.startFrom')}</legend>
        {choices.map((choice) => (
          <div key={choice}>
            <label className="choice">
              <input
                type="radio"
                name="start_from"
                value={choice}
                checked={from === choice}
                disabled={choice === 'installed' && installed.length === 0}
                onChange={() => setFrom(choice)}
              />{' '}
              {t(`app.adminWorkspaces.from.${choice}`)}
            </label>
            {choice === 'installed' && templates.data?.length === 0 && (
              <p className="field-hint">{t('app.adminWorkspaces.noTemplates')}</p>
            )}
            {choice === 'installed' && templates.problem && (
              <p className="field-hint">{translator.formatProblem(templates.problem)}</p>
            )}
          </div>
        ))}
      </fieldset>
      {from === 'empty' && <EmptyWorkspace />}
      {from !== 'empty' && <TemplateWorkspace key={from} from={from} templates={installed} />}
    </Page>
  );
}
