/**
 * A resource's page (`/o/:org/r/:resource`, M8 spec §6.2), the permalink its QR code holds:
 * its picture and fields, its handover state ("Out with Bob since …, due …", or "Overdue since …"), and for each
 * workspace that has it and the person may view, its next 14 days as a short agenda, busy blocks for what the person
 * may not see, and "Book", which opens that workspace's new-booking dialog with the resource picked (`?book=`).
 *
 * The reads: the resource and its type; the workspaces whose tree has it; each one's timeline for the 14 days, keeping
 * this resource's rows; the loans out now and the overdue ones (`GET /v1/bookings?resource_id=…`, across workspaces,
 * `overdue` windowless), whose `include=users` names who has them.
 *
 * An item of Equipment & rooms (M10 spec §6.3) has Equipment's section in its workspace's place (`ItemSection`): asked
 * only when the organization has Equipment and its workspace is among those read here; otherwise the page is as above.
 * Once the section shows the item, the handover state above it is in Equipment's zone too, which the page names when
 * it isn't the reader's; until the section knows, that line waits, so its times never change zone under the reader.
 */
import EventAvailableOutlined from '@mui/icons-material/EventAvailableOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import MuiLink from '@mui/material/Link';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import {
  type ApiClient,
  type Booking,
  type FieldDef,
  fieldValueText,
  type Resource,
  type ResourceType,
  type User,
} from '@open-scheduler/core';
import { Fragment, type ReactNode, useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useImages } from '../api/use-images';
import { useI18n } from '../i18n/provider';
import { equipmentWorkspaceOf, ItemSection, ItemZone } from '../products/equipment/item-section';
import { useShell } from '../products/shell-data';
import { Facts } from '../reads/describe';
import { Rows } from '../reads/rows';
import { useClients } from '../session/session';
import { Empty } from '../ui/empty';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { formatWhen, windowFromToday } from '../ui/when';
import { NotFound } from './not-found';

export const AGENDA_DAYS = 14;
/** The most workspaces whose agenda the page reads; the rest are left out. */
export const WORKSPACES_SHOWN = 20;
const LOANS_PAGE = 200;

interface Entry {
  key: string;
  start: string;
  end: string;
  /** The booking type's name, or null for a busy block. */
  what: string | null;
  /** The booking type's id, or null for a busy block or a private booking. */
  type: string | null;
  booking: string | null;
}

interface Agenda {
  id: string;
  name: string;
  canBook: boolean;
  entries: Entry[];
  /** Its bookings couldn't be read: the page says so, never that it's free. */
  failed?: boolean;
}

interface Loan {
  booking: Booking;
  who: string | null;
}

interface ResourceRead {
  resource: Resource;
  type: ResourceType | null;
  agendas: Agenda[];
  out: Loan | null;
  overdue: Loan | null;
  /** The loans couldn't be read, so the page can't say whether it's out. */
  loansFailed: boolean;
}

function touches(item: { resources: readonly { resource_id: string }[] }, resource: string): boolean {
  return item.resources.some((allocation) => allocation.resource_id === resource);
}

async function agendaOf(
  library: ApiClient,
  workspace: { id: string; name: string },
  canBook: boolean,
  resource: string,
  window: { from: string; to: string },
  signal: AbortSignal,
): Promise<Agenda> {
  const read = await unwrap(
    library.GET('/v1/workspaces/{workspace_id}/timeline', {
      params: { path: { workspace_id: workspace.id }, query: window },
      signal,
    }),
  );
  const types = new Map([...read.booking_types, ...read.other_booking_types].map((type) => [type.id, type.name]));
  const entries: Entry[] = [
    ...[...read.bookings, ...read.others]
      .filter((booking) => touches(booking, resource))
      .map((booking) => ({
        key: `b:${booking.id}`,
        start: booking.start,
        end: booking.end,
        what: types.get(booking.booking_type_id) ?? null,
        type: booking.booking_type_id,
        booking: booking.workspace_id === workspace.id ? booking.id : null,
      })),
    ...read.private_bookings
      .filter((booking) => touches(booking, resource))
      .map((booking) => ({
        key: `p:${booking.id}`,
        start: booking.start,
        end: booking.end,
        what: null,
        type: null,
        booking: null,
      })),
    ...read.busy
      .filter((block) => block.resource_id === resource)
      .map((block, index) => ({
        key: `busy:${index}`,
        start: block.start,
        end: block.end,
        what: null,
        type: null,
        booking: null,
      })),
  ];
  entries.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  return { id: workspace.id, name: workspace.name, canBook, entries };
}

/** The first loan of the list that's out (checked out, not returned), with who has it. */
function loanOut(page: { items: Booking[]; users?: User[] | null }): Loan | null {
  const found = page.items.find((booking) => booking.checked_out_at && !booking.returned_at);
  if (!found) return null;
  // Whose loan it is, as on the desk's page: whoever checked it out may be the desk.
  const person = found.booked_for ?? found.created_by;
  const who = page.users?.find((user) => user.id === person)?.display_name ?? null;
  return { booking: found, who };
}

async function readResource(library: ApiClient, id: string, zone: string, signal: AbortSignal): Promise<ResourceRead> {
  const resource = await unwrap(
    library.GET('/v1/resources/{resource_id}', { params: { path: { resource_id: id } }, signal }),
  );
  const window = windowFromToday(zone, AGENDA_DAYS);
  const now = new Date().toISOString();
  const [type, workspaces, current, late] = await Promise.all([
    unwrap(
      library.GET('/v1/resource-types/{resource_type_id}', {
        params: { path: { resource_type_id: resource.resource_type_id } },
        signal,
      }),
    ).catch(() => null),
    // `include=actions`, else the list has no `actions`, and no workspace offers "Book".
    unwrap(
      library.GET('/v1/workspaces', {
        params: { query: { resource_id: id, include: 'actions', limit: WORKSPACES_SHOWN } },
        signal,
      }),
    ),
    unwrap(
      library.GET('/v1/bookings', {
        params: { query: { resource_id: id, from: now, to: window.to, include: 'users', limit: LOANS_PAGE } },
        signal,
      }),
    ).catch(() => null),
    unwrap(
      library.GET('/v1/bookings', {
        params: { query: { resource_id: id, overdue: true, include: 'users', limit: LOANS_PAGE } },
        signal,
      }),
    ).catch(() => null),
  ]);
  const actions = (workspaces as { actions?: Record<string, readonly string[]> }).actions ?? {};
  const agendas = await Promise.all(
    workspaces.items.map((workspace) =>
      agendaOf(library, workspace, actions[workspace.id]?.includes('book') ?? false, id, window, signal).catch(
        () =>
          ({
            id: workspace.id,
            name: workspace.name,
            canBook: actions[workspace.id]?.includes('book') ?? false,
            entries: [],
            failed: true,
          }) satisfies Agenda,
      ),
    ),
  );
  const overdue = late ? loanOut(late) : null;
  const out = current ? loanOut(current) : null;
  return { resource, type, agendas, out: overdue ? null : out, overdue, loansFailed: !current || !late };
}

/** `agenda` without the bookings of the booking type `hidden`. */
function without(agenda: Agenda, hidden: string): Agenda {
  return { ...agenda, entries: agenda.entries.filter((entry) => entry.type !== hidden) };
}

/** The file id of the resource's first `image` field that has one. */
function pictureOf(resource: Resource, type: ResourceType | null): string | null {
  for (const def of (type?.field_defs ?? []) as FieldDef[]) {
    const value = resource.fields?.[def.key];
    if (def.type === 'image' && typeof value === 'string' && value !== '') return value;
  }
  return null;
}

const PictureFrame = styled('img')({
  maxWidth: 'min(20rem, 100%)',
  maxHeight: '16rem',
  objectFit: 'contain',
  border: '1px solid var(--mui-palette-divider)',
  borderRadius: 10,
});

function Picture(props: { library: ApiClient; file: string; name: string }) {
  const picture = useImages(props.library);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void picture(props.file).then((found) => {
      if (live) setUrl(found);
    });
    return () => {
      live = false;
    };
  }, [picture, props.file]);
  if (!url) return null;
  return <PictureFrame src={url} alt={props.name} />;
}

function Fields(props: { resource: Resource; type: ResourceType | null }) {
  const { tag } = useI18n();
  const rows = ((props.type?.field_defs ?? []) as FieldDef[])
    .filter((def) => def.type !== 'image')
    .map((def) => ({ def, text: fieldValueText(def, props.resource.fields?.[def.key], tag) }))
    .filter((row) => row.text !== '');
  if (rows.length === 0) return null;
  return (
    <Facts>
      {rows.map(({ def, text }) => (
        <Fragment key={def.key}>
          <dt>{def.label || def.key}</dt>
          <dd>{text}</dd>
        </Fragment>
      ))}
    </Facts>
  );
}

function Handover(props: { organization: string; out: Loan | null; overdue: Loan | null; failed: boolean }) {
  const { t, tag, zone } = useI18n();
  const page = (booking: string) =>
    `/o/${encodeURIComponent(props.organization)}/bookings/${encodeURIComponent(booking)}`;
  const when = new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' });
  const someone = t('app.history.someone');
  if (props.failed && !props.overdue) {
    return (
      <Line>
        <Notice kind="error">{t('app.resource.loansFailed')}</Notice>
      </Line>
    );
  }
  if (props.overdue) {
    const { booking, who } = props.overdue;
    return (
      <Line>
        <Notice kind="warning" role="status">
          <MuiLink component={Link} to={page(booking.id)} sx={{ color: 'inherit', fontWeight: 600 }} underline="always">
            {t('app.resource.overdue', { due: when.format(new Date(booking.end)), who: who ?? someone })}
          </MuiLink>
        </Notice>
      </Line>
    );
  }
  if (props.out) {
    const { booking, who } = props.out;
    const since = booking.checked_out_at ?? booking.start;
    return (
      <Line>
        <Notice kind="info" role="status">
          <MuiLink component={Link} to={page(booking.id)} sx={{ color: 'inherit' }} underline="always">
            {t('app.resource.out', {
              who: who ?? someone,
              since: when.format(new Date(since)),
              due: when.format(new Date(booking.end)),
            })}
          </MuiLink>
        </Notice>
      </Line>
    );
  }
  return null;
}

/** `offerBook`: the workspace's own "Book" (false where a product books the resource itself). */
function AgendaSection(props: { organization: string; resource: string; agenda: Agenda; offerBook?: boolean }) {
  const { t, tag, zone } = useI18n();
  const { agenda, organization, resource } = props;
  const base = `/o/${encodeURIComponent(organization)}`;
  return (
    <AgendaPart className="resource-agenda">
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Typography variant="h2">{agenda.name}</Typography>
        {agenda.canBook && props.offerBook !== false && (
          <Button
            component={Link}
            to={`${base}/w/${encodeURIComponent(agenda.id)}?${new URLSearchParams({ book: resource })}`}
            aria-label={t('app.resource.bookIn', { workspace: agenda.name })}
            variant="contained"
            color="primary"
            startIcon={<EventAvailableOutlined />}
          >
            {t('app.resource.book')}
          </Button>
        )}
      </Box>
      {agenda.failed ? (
        <Notice kind="error">{t('app.resource.agendaFailed')}</Notice>
      ) : agenda.entries.length === 0 ? (
        <Empty title={t('app.resource.free', { days: AGENDA_DAYS })} />
      ) : (
        <Rows>
          {agenda.entries.map((entry) => (
            <li key={entry.key}>
              <Box component="span" sx={{ flex: '0 1 22rem', fontVariantNumeric: 'tabular-nums' }}>
                {formatWhen(entry.start, entry.end, tag, zone)}
              </Box>
              {entry.booking ? (
                <MuiLink component={Link} to={`${base}/bookings/${encodeURIComponent(entry.booking)}`}>
                  {entry.what ?? t('app.resource.busy')}
                </MuiLink>
              ) : (
                <Box component="span" sx={entry.what === null ? { color: 'text.secondary' } : {}}>
                  {entry.what ?? t('app.resource.busy')}
                </Box>
              )}
            </li>
          ))}
        </Rows>
      )}
    </AgendaPart>
  );
}

const AgendaPart = styled('section')({ display: 'grid', gap: 12, marginBlock: 28 });

/** A line about the resource as it is now, on a row of its own. */
const Line = styled('div')({ marginBlock: 16 });

/** Its picture beside its fields, under each other on a phone; nothing where it has neither. */
const Summary = styled(Card)({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'flex-start',
  gap: 24,
  padding: 20,
  '&:empty': { display: 'none' },
  '& > dl': { flex: '1 1 14rem' },
});

export function ResourcePermalinkPage() {
  const { t, zone } = useI18n();
  const { org = '', resource: id = '' } = useParams();
  const { library } = useClients();
  const state = useApi((signal) => readResource(library, id, zone, signal), [library, id, zone]);
  const equipment = equipmentWorkspaceOf(useShell());
  /** What Equipment's section said of this resource: its zone when it shows it as an item, else null. */
  const [item, setItem] = useState<{ id: string; zone: string | null } | null>(null);
  const onZone = useCallback((itemZone: string | null) => setItem({ id, zone: itemZone }), [id]);
  if (state.problem?.status === 404 || state.problem?.status === 422) return <NotFound />;
  const data = state.data;
  const picture = data ? pictureOf(data.resource, data.type) : null;
  const inEquipment = equipment !== null && (data?.agendas.some((agenda) => agenda.id === equipment) ?? false);
  // undefined while Equipment's section hasn't said yet; null: the page as it was.
  const itemZone = inEquipment ? (item?.id === id ? item.zone : undefined) : null;
  return (
    <Page title={data?.resource.name ?? t('app.resource.title')}>
      {/* A read again (after a booking on the page) keeps what the page shows. */}
      <Loaded loading={state.loading && !data} problem={data ? null : state.problem} reload={state.reload}>
        {data && (
          <>
            <Summary>
              {picture && <Picture library={library} file={picture} name={data.resource.name} />}
              <Fields resource={data.resource} type={data.type} />
            </Summary>
            {itemZone === null ? (
              <Handover organization={org} out={data.out} overdue={data.overdue} failed={data.loansFailed} />
            ) : (
              itemZone !== undefined && (
                <ItemZone zone={itemZone}>
                  <Handover organization={org} out={data.out} overdue={data.overdue} failed={data.loansFailed} />
                </ItemZone>
              )
            )}
            {data.agendas.length === 0 ? (
              <Empty title={t('app.resource.nowhere')} />
            ) : (
              data.agendas.map(
                (agenda): ReactNode =>
                  agenda.id === equipment ? (
                    <ItemSection
                      key={agenda.id}
                      organization={org}
                      workspace={agenda.id}
                      resource={data.resource}
                      canBook={agenda.canBook}
                      agenda={(hidden, offerBook) => (
                        <AgendaSection
                          organization={org}
                          resource={id}
                          agenda={hidden ? without(agenda, hidden) : agenda}
                          offerBook={offerBook}
                        />
                      )}
                      onChanged={state.reload}
                      onZone={onZone}
                    />
                  ) : (
                    <AgendaSection key={agenda.id} organization={org} resource={id} agenda={agenda} />
                  ),
              )
            )}
          </>
        )}
      </Loaded>
    </Page>
  );
}
