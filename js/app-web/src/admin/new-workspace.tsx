/**
 * A new workspace, in a dialog over the list of workspaces (`/o/<id>/admin/advanced/workspaces/new`): it starts empty
 * (name, time zone, description), from an installed template, or from a template file read in the browser and described by
 * the server in the UI's language. A template's parameters are custom fields under `parameters`; its sample bookings
 * come too unless unticked. "Check" applies it as a dry run and shows what would be made and each warning; "Create"
 * applies it and opens the new workspace. A problem in the template itself reads with its place in the document.
 *
 * The choice stands beside the fields it leads to, where the dialog has room for both: it stays under the pointer
 * whatever is chosen, and a template's preview is as wide as in a form of one column.
 *
 * Every template choice shows what it makes (M9 spec §3.5): the preview `describe` answers, read again with the
 * parameters at "Check". "Describe it" (M9 part B) is offered when the AI plugin says setup is on; its document goes
 * through the same steps as a file's.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { ApiProblem, problemOf, unwrap } from '../api/problems';
import type {
  TemplateAppliedOut,
  TemplateDescriptionOut,
  TemplatePreviewOut,
  TemplateSummaryOut,
  TemplateWarningOut,
} from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { browserZone, localeRegion, type Place, placeValues } from '../pages/place-defaults';
import { useShell } from '../products/shell-data';
import { useClients, useSession } from '../session/session';
import { CheckboxField, Field, FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { FileField } from '../ui/file-field';
import { FormPart, TWO } from '../ui/form-columns';
import { FormDialog } from '../ui/form-dialog';
import { Hint } from '../ui/hint';
import { Notice } from '../ui/notice';
import { ChoiceLine, ChoiceList } from './choices';
import { CustomFields, type CustomFieldsHandle } from './custom-fields';
import { DescribeIt, storedSetup, type Written } from './describe-it';
import { Found } from './found';
import { useFocusLater } from './list';
import { formProblem } from './refusal';
import { StartForm, useGiven, useStartForm } from './start-form';
import { inDocument } from './template-paths';
import { TemplatePreview } from './template-preview';
import { TimeZoneField } from './time-zone';

export type StartFrom = 'empty' | 'installed' | 'file' | 'describe';

/** What the workspace's settings read from the location's state once it is made: there its name isn't the heading. */
export interface CreatedState {
  created: string;
}

/** Goes on from here: the workspace is made. */
type OnMade = (workspace: { id: string; name: string }) => void;

function EmptyWorkspace(props: { onZone(): void; onMade: OnMade }) {
  const { t } = useI18n();
  const { library } = useClients();
  useStartForm({
    submit: t('app.adminWorkspaces.create'),
    send: async (data) => {
      const text = (name: string) => String(data.get(name) ?? '').trim();
      const body = { name: text('name'), time_zone: text('time_zone'), description: text('description') || null };
      props.onMade(await unwrap(library.POST('/v1/workspaces', { body })));
    },
  });

  return (
    <>
      <Field name="name" label={t('app.adminWorkspaces.name')} required autoComplete="off" />
      <TimeZoneField name="time_zone" label={t('app.adminWorkspaces.timeZone')} onChange={props.onZone} />
      <TextAreaField name="description" label={t('app.adminWorkspaces.description')} rows={2} />
    </>
  );
}

function Warnings(props: { warnings: readonly TemplateWarningOut[] }) {
  const { t, translator } = useI18n();
  if (props.warnings.length === 0) return null;
  return (
    <>
      <Typography variant="h3">{t('app.adminWorkspaces.warnings')}</Typography>
      <Found>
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
      </Found>
    </>
  );
}

/**
 * The values a template's parameters start with: its defaults, then the browser's zone
 * and the UI locale's country where it takes them. A template the AI wrote keeps its own defaults: it chose them from
 * the description, and its setup's dry run checked them.
 */
function prefilled(
  shown: TemplateSummaryOut | TemplateDescriptionOut | undefined | null,
  place: Place,
  written: boolean,
): Record<string, unknown> {
  if (!shown) return {};
  if (written) return { ...(shown.defaults ?? {}) };
  const keys = shown.parameters.map((parameter) => parameter.key);
  return { ...(shown.defaults ?? {}), ...placeValues(keys, place) };
}

function TemplateWorkspace(props: {
  from: 'installed' | 'file' | 'describe';
  templates: readonly TemplateSummaryOut[];
  /** "Describe it"'s document, its samples flag and the setup's dry run's warnings. */
  written?: Written;
  onMade: OnMade;
}) {
  const { t, translator, tag } = useI18n();
  // A written template is made in the language its setup was checked in; the others in the page's.
  const locale = props.from === 'describe' && props.written ? props.written.locale : tag;
  const { library } = useClients();
  const later = useFocusLater();
  const [chosen, setChosen] = useState(props.templates[0]?.id ?? '');
  const [document, setDocument] = useState<Record<string, unknown> | null>(props.written?.template ?? null);
  const [described, setDescribed] = useState<TemplateDescriptionOut | null>(null);
  const [preview, setPreview] = useState<TemplatePreviewOut | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileProblem, setFileProblem] = useState<ApiProblem['problem'] | string | null>(null);
  const [checked, setChecked] = useState<TemplateAppliedOut | null>(null);
  const handle = useRef<CustomFieldsHandle>(null);
  const picks = useRef(0);
  const result = useRef<HTMLDivElement>(null);
  const shown = props.from === 'installed' ? props.templates.find((item) => item.id === chosen) : described;
  const written = props.written;
  const countries = useApi((signal) => unwrap(library.GET('/v1/holidays/countries', { signal })), [library]);
  const place = useMemo<Place>(
    () => ({
      zone: browserZone(),
      region: localeRegion(tag),
      countries: new Set((countries.data ?? []).map((country) => country.code)),
    }),
    [countries.data, tag],
  );
  const values = useMemo(() => prefilled(shown, place, props.from === 'describe'), [shown, place, props.from]);
  // The values' content: a new object with the same values (a parent drawn again) reads nothing again.
  const valuesKey = JSON.stringify(values);
  const writtenTemplate = written?.template;

  // A written document is described once, like a file's: its parameters, and its preview with its defaults.
  useEffect(() => {
    if (props.from !== 'describe' || !writtenTemplate) return;
    let stale = false;
    unwrap(library.POST('/v1/templates/describe', { body: { template: writtenTemplate, locale } })).then(
      (answer) => {
        if (stale) return;
        setDescribed(answer);
        setPreview(answer.preview ?? null);
      },
      (error: unknown) => {
        // The preview is a help: the template's own problems show at "Check" and "Create".
        if (!stale) setFileProblem(problemOf(error).problem);
      },
    );
    return () => {
      stale = true;
    };
  }, [library, locale, props.from, writtenTemplate]);

  // The preview is what "Create" would make with the values the form starts with: an installed
  // template's follows the choice; a file's or a written one's is read again when those values aren't its defaults.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `valuesKey` is `values`' content
  useEffect(() => {
    const template = props.from === 'installed' ? chosen : document;
    if (!template || !shown) return;
    const defaults = JSON.stringify({ ...(shown.defaults ?? {}) });
    if (props.from !== 'installed' && valuesKey === defaults) return; // described with its defaults already
    let stale = false;
    if (props.from === 'installed') setPreview(null);
    unwrap(library.POST('/v1/templates/describe', { body: { template, locale, parameters: values } })).then(
      (answer) => {
        if (!stale) setPreview(answer.preview ?? null);
      },
      () => {
        // The preview is a help: the template's own problems show at "Check" and "Create".
      },
    );
    return () => {
      stale = true;
    };
  }, [chosen, document, library, locale, props.from, shown?.defaults, valuesKey]);

  /** Each item's text, the template's with its place in the document. */
  const placed = (problem: ApiProblem['problem']): string =>
    problem.errors?.length
      ? problem.errors
          .map((item) => {
            const text = translator.t(item.code, item.params ?? {}, item.path);
            const where = inDocument(item.path);
            return where ? t('app.adminWorkspaces.atPath', { where: where.join('.'), text }) : text;
          })
          .join('\n')
      : translator.formatProblem(problem);
  const fileTrouble = fileProblem === null || typeof fileProblem === 'string' ? fileProblem : placed(fileProblem);

  const pick = async (file: File) => {
    picks.current += 1;
    const round = picks.current;
    setFileName(file.name);
    setChecked(null);
    setDocument(null);
    setDescribed(null);
    setFileProblem(null);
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
      const answer = await unwrap(library.POST('/v1/templates/describe', { body: { template, locale } }));
      if (round !== picks.current) return;
      setDocument(template);
      setDescribed(answer);
      setPreview(answer.preview ?? null);
    } catch (error) {
      const found = problemOf(error);
      if (round === picks.current && !found.handled) setFileProblem(found.problem);
    }
  };

  // "Check" is the form's other submit button: the button that sent it says which, so a click the form drops while
  // busy leaves nothing behind.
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
    // A prefilled value cleared is null: the template's default doesn't come back (decision 1). Until the fields show,
    // once the countries are read, nobody cleared one: the values go as they are, without the browser's country.
    const parameters = {
      ...(handle.current ? Object.fromEntries(Object.keys(values).map((key) => [key, null])) : values),
      ...(handle.current?.read() ?? {}),
    };
    let answer: TemplateAppliedOut;
    try {
      answer = await unwrap(
        library.POST('/v1/templates/apply', {
          body: {
            template,
            parameters,
            samples: data.get('samples') === 'on',
            locale,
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
      // The preview as it would be made with these parameters (M9 spec §3.5).
      try {
        const again = await unwrap(library.POST('/v1/templates/describe', { body: { template, locale, parameters } }));
        setPreview(again.preview ?? null);
      } catch {
        // the dry run passed: a preview that can't be read again keeps the last one
      }
      return;
    }
    props.onMade(answer.workspace);
  };
  useStartForm({
    submit: t('app.adminWorkspaces.create'),
    check: true,
    about: props.from === 'installed' ? chosen : String(picks.current),
    send: apply,
  });

  return (
    <>
      {props.from === 'installed' ? (
        <SelectField
          name="template"
          label={t('app.adminWorkspaces.template')}
          options={props.templates.map((item) => ({ value: item.id, label: item.name }))}
          value={chosen}
          onChange={(value) => {
            setChosen(value);
            setChecked(null);
          }}
        />
      ) : props.from === 'file' ? (
        <FileField
          name="template_file"
          label={t('app.adminWorkspaces.file')}
          hint={t('app.adminWorkspaces.fileHint')}
          button={t('app.adminWorkspaces.fileButton')}
          accept=".json,application/json"
          chosen={fileName}
          problem={fileTrouble}
          onChoose={(file) => void pick(file)}
        />
      ) : (
        fileTrouble && <Notice kind="error">{fileTrouble}</Notice>
      )}
      {shown && (
        <>
          {props.from !== 'installed' && (
            <Typography variant="h3" sx={{ overflowWrap: 'anywhere' }}>
              {shown.name}
            </Typography>
          )}
          {shown.description && <Hint>{shown.description}</Hint>}
          {shown.parameters.length > 0 && !countries.loading && (
            <>
              <Typography variant="h3">{t('app.adminWorkspaces.parameters')}</Typography>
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
      {preview && <TemplatePreview preview={preview} />}
      <CheckboxField
        name="samples"
        label={t('app.adminWorkspaces.samples')}
        defaultChecked={written?.samples ?? true}
      />
      {written && !checked && <Warnings warnings={written.warnings} />}
      {checked && (
        <>
          <Notice kind="success" role="status" ref={result} tabIndex={-1}>
            {t('app.adminWorkspaces.wouldCreate', { name: checked.workspace.name })}
          </Notice>
          <Warnings warnings={checked.warnings} />
        </>
      )}
    </>
  );
}

/** The choice beside the fields it leads to, or over them. */
const Beside = styled('div')({
  display: 'grid',
  gap: 18,
  [TWO]: { gridTemplateColumns: '16rem minmax(0, 1fr)', gap: 28, alignItems: 'start' },
});

const Choice = styled('div')({ minWidth: 0 });

export function NewWorkspaceDialog(props: { onClose(): void }) {
  const { t, translator, tag } = useI18n();
  const { library, ai } = useClients();
  const person = useSession().session?.user.id ?? '';
  const { org = '' } = useParams();
  const [from, setFrom] = useState<StartFrom>('empty');
  // Absent when the AI plugin isn't installed: then there's no "Describe it".
  const status = useApi((signal) => unwrap(ai.GET('/v1/plugins/ai/status', { signal })), [ai]);
  const setupOn = status.data?.setup === true;
  const choice = useRef<HTMLDivElement>(null);
  const later = useFocusLater();
  // Whether the admin has chosen a start or typed in the form.
  const begun = useRef(false);
  // A setup this tab started is picked up again (a reload), unless the status comes after the admin has begun: what
  // they typed would go. "Describe it" then resumes it.
  useEffect(() => {
    if (!setupOn || begun.current || !storedSetup(org, person)) return;
    setFrom('describe');
    // The dialog opened with the focus on the first choice, which is no longer the chosen one.
    later(() => {
      if (choice.current?.contains(document.activeElement))
        choice.current.querySelector<HTMLElement>(':checked')?.focus();
    });
  }, [setupOn, org, person, later]);
  const templates = useApi(
    (signal) => unwrap(library.GET('/v1/templates', { params: { query: { locale: tag } }, signal })),
    [library, tag],
  );
  // A product's own make its workspace when the product is added (Products), not here.
  const installed = (templates.data ?? []).filter((template) => !template.product);
  const noTemplates = templates.problem
    ? translator.formatProblem(templates.problem)
    : templates.data && installed.length === 0 && t('app.adminWorkspaces.noTemplates');
  const choices: StartFrom[] = setupOn ? ['empty', 'installed', 'file', 'describe'] : ['empty', 'installed', 'file'];

  const { foot, send, give } = useGiven(t('app.adminWorkspaces.create'));
  const navigate = useNavigate();
  const shell = useShell();
  /** Its page is on its way: pressed again meanwhile, the button makes no second one. */
  const made = useRef(false);
  const goOn: OnMade = (workspace) => {
    made.current = true;
    shell?.reload(); // the navigation lists it
    const state: CreatedState = { created: workspace.name };
    // In the dialog's place: Back leads to the list, not to a form that is sent.
    navigate(`/o/${org}/admin/advanced/workspaces/${workspace.id}`, { replace: true, state });
  };

  return (
    <FormDialog
      title={t('app.adminWorkspaces.new')}
      maxWidth="md"
      submit={foot.submit}
      about={foot.about}
      more={
        foot.check && (
          <Button type="submit" data-check="true">
            {t('app.adminWorkspaces.check')}
          </Button>
        )
      }
      onSubmit={async (data, submitter) => {
        if (!made.current) await send.current(data, submitter);
        return false; // it has gone on to the new workspace, or there is something to read here
      }}
      onClose={props.onClose}
    >
      <Beside>
        <Choice
          ref={choice}
          onKeyDown={(event) => {
            // Enter on a choice would send the form, and make a template's workspace before anyone has read what it is.
            if (event.key === 'Enter') event.preventDefault();
          }}
        >
          <FieldGroup name="start_from" legend={t('app.adminWorkspaces.startFrom')}>
            <ChoiceList>
              {choices.map((start) => (
                <Fragment key={start}>
                  <ChoiceLine
                    kind="radio"
                    name="start_from"
                    value={start}
                    label={t(`app.adminWorkspaces.from.${start}`)}
                    checked={from === start}
                    disabled={start === 'installed' && installed.length === 0}
                    onChange={() => {
                      begun.current = true;
                      setFrom(start);
                    }}
                  />
                  {start === 'installed' && noTemplates && (
                    <Box sx={{ pl: 3.5, mb: 0.5 }}>
                      <Hint>{noTemplates}</Hint>
                    </Box>
                  )}
                </Fragment>
              ))}
            </ChoiceList>
          </FieldGroup>
        </Choice>
        <StartForm value={give}>
          <FormPart
            onChange={() => {
              begun.current = true;
            }}
          >
            {from === 'empty' && (
              // A list picked from with a mouse has no change event of the browser's.
              <EmptyWorkspace
                onZone={() => {
                  begun.current = true;
                }}
                onMade={goOn}
              />
            )}
            {(from === 'installed' || from === 'file') && (
              <TemplateWorkspace key={from} from={from} templates={installed} onMade={goOn} />
            )}
            {from === 'describe' && setupOn && (
              <DescribeIt
                org={org}
                template={(written, onCreated) => (
                  <TemplateWorkspace
                    from="describe"
                    templates={installed}
                    written={written}
                    onMade={(workspace) => {
                      onCreated();
                      goOn(workspace);
                    }}
                  />
                )}
              />
            )}
          </FormPart>
        </StartForm>
      </Beside>
    </FormDialog>
  );
}
