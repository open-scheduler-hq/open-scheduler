/**
 * A category's settings in Equipment's Settings (`?category=<id>`, M10 spec §6.2): its booking limits (through the
 * plugin), its step, approval and hand-over (the core's booking type, those fields alone), whether every item needs a
 * qualification and whether they are checked at all, a limit per person (a quota of its booking type alone, in hours
 * a week or a month), its opening hours, and its items with limits or hours of their own.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { unwrap } from '../../api/problems';
import type { BookingTypeOut, BookingTypePatch } from '../../api/types';
import { type ApiState, useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { Rows } from '../../reads/rows';
import { useClients } from '../../session/session';
import { CheckboxField, SelectField } from '../../ui/field';
import { Form } from '../../ui/form';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Last, SettingsColumns } from '../../ui/settings-columns';
import { Section, useStatus } from '../parts/section';
import { useStored } from '../use-stored';
import type { EquipmentCategory, Handover } from './data';
import type { SettingsViewProps } from './settings';
import { OwnHoursSection } from './settings-own-hours';
import { PerPersonSection } from './settings-per-person';
import {
  CategoryLimitsSection,
  categoryLimits,
  limitedItems,
  putCategoryLimits,
  qualificationChecked,
} from './settings-rules';
import type { EquipmentTree } from './tree';
import { BackTo, ViewLead } from './view';

/** The steps offered; a stored other one is offered too. */
const STEPS = [5, 10, 15, 30, 60];
const HANDOVERS: readonly Handover[] = ['staff', 'self', 'none'];

/** A booking type read by its id (a category's). */
export function useBookingType(id: string): ApiState<BookingTypeOut> {
  const { library } = useClients();
  return useApi(
    (signal) =>
      unwrap(library.GET('/v1/booking-types/{booking_type_id}', { params: { path: { booking_type_id: id } }, signal })),
    [library, id],
  );
}

export function CategorySettings(props: SettingsViewProps & { id: string }) {
  const { t } = useI18n();
  const category = props.data.allCategories.find((item) => item.id === props.id);
  if (!category) {
    return (
      <>
        <BackTo to="?">{t('app.equipment.settings.allSettings')}</BackTo>
        <Notice kind="info">{t('app.equipment.settings.noCategory')}</Notice>
      </>
    );
  }
  return <CategoryView {...props} category={category} />;
}

function CategoryView(props: SettingsViewProps & { category: EquipmentCategory }) {
  const { t } = useI18n();
  const { category } = props;
  const read = useBookingType(category.bookingType);
  // One for all the sections: what one has just saved, the next one starts from.
  const [type, store] = useStored(read.data);
  const saved = (answer: BookingTypeOut) => {
    store(() => answer);
    read.reload();
  };
  return (
    <>
      <ViewLead
        title={t('app.equipment.settings.ofCategory', { name: category.name })}
        back={t('app.equipment.settings.allSettings')}
        to="?"
      />
      <SettingsColumns>
        <div>
          <Loaded loading={read.loading && !type} problem={type ? null : read.problem} reload={read.reload}>
            {type && (
              <>
                <CategoryLimitsSection category={category} type={type} saved={saved} />
                <BookingsSection type={type} saved={saved} />
              </>
            )}
          </Loaded>
        </div>
        <div>
          {type && (
            <QualificationsSection
              category={category}
              type={type}
              reload={() => {
                read.reload();
                props.reload();
              }}
              saved={saved}
            />
          )}
          <PerPersonSection workspace={props.workspace} category={category} />
        </div>
        <Last>
          <OwnHoursSection of={{ category: category.id }} />
          {type && <OwnItemsSection category={category} type={type} tree={props.tree} />}
        </Last>
      </SettingsColumns>
    </>
  );
}

function BookingsSection(props: { type: BookingTypeOut; saved(answer: BookingTypeOut): void }) {
  const { t } = useI18n();
  const { library } = useClients();
  const status = useStatus();
  const { type } = props;
  const handover = type.handover ?? 'none';

  const save = async (form: FormData) => {
    status.say(null);
    // Only these: the booking type's rules are never sent from here (the plugin keeps them).
    const changes: BookingTypePatch = {};
    const step = Number(form.get('minute_step'));
    if (step !== type.minute_step) changes.minute_step = step;
    const approval = form.get('approval') === 'on' ? 'required' : 'none';
    if (approval !== type.approval) changes.approval = approval;
    const wanted = String(form.get('handover') ?? '') as Handover;
    if (HANDOVERS.includes(wanted) && wanted !== handover) changes.handover = wanted;
    if (Object.keys(changes).length === 0) {
      status.say(t('app.admin.unchanged'));
      return;
    }
    const answer = await unwrap(
      library.PATCH('/v1/booking-types/{booking_type_id}', {
        params: { path: { booking_type_id: type.id } },
        body: changes,
      }),
    );
    status.say(t('app.admin.saved'), true);
    props.saved(answer);
  };

  return (
    <Section title={t('app.equipment.settings.bookings')} status={status}>
      <Form
        key={JSON.stringify([type.minute_step, type.approval, handover])}
        label={t('app.equipment.settings.bookings')}
        submit={t('app.save')}
        onSubmit={save}
      >
        <BookingsFields type={type} handover={handover} />
      </Form>
    </Section>
  );
}

function BookingsFields(props: { type: BookingTypeOut; handover: Handover }) {
  const { t } = useI18n();
  const { type } = props;
  const [approval, setApproval] = useState(type.approval === 'required');
  const steps = [...new Set([...STEPS, type.minute_step])].sort((a, b) => a - b);
  return (
    <>
      <SelectField
        name="minute_step"
        label={t('app.equipment.settings.step')}
        options={steps.map((minutes) => ({
          value: String(minutes),
          label: t('app.equipment.settings.stepMinutes', { minutes }),
        }))}
        defaultValue={String(type.minute_step)}
      />
      <CheckboxField
        name="approval"
        label={t('app.equipment.settings.approval')}
        hint={t('app.equipment.settings.approvalHint')}
        defaultChecked={approval}
        onChange={setApproval}
      />
      {type.approval === 'required' && !approval && (
        <Notice kind="info">{t('app.equipment.settings.approvalOff')}</Notice>
      )}
      <SelectField
        name="handover"
        label={t('app.equipment.settings.handover')}
        hint={t('app.equipment.settings.handoverHint')}
        options={HANDOVERS.map((value) => ({ value, label: t(`app.equipment.settings.handover.${value}`) }))}
        defaultValue={props.handover}
      />
    </>
  );
}

function QualificationsSection(props: {
  category: EquipmentCategory;
  type: BookingTypeOut;
  /** The booking type and Equipment's categories read again. */
  reload(): void;
  saved(answer: BookingTypeOut): void;
}) {
  const { t } = useI18n();
  const { products } = useClients();
  const status = useStatus();
  const [busy, setBusy] = useState(false);
  const checked = qualificationChecked(props.type.rules);
  const [category, store] = useStored(props.category);

  /** The limits saved as they are: the plugin's route puts the check back. */
  const checkAgain = async () => {
    status.say(null);
    setBusy(true);
    let answer: BookingTypeOut;
    try {
      answer = await putCategoryLimits(products, props.category.id, categoryLimits(props.type.rules));
    } catch (error) {
      status.refuse(error);
      return;
    } finally {
      setBusy(false);
    }
    status.say(t('app.equipment.settings.checkedAgain'), true);
    props.saved(answer);
  };

  const save = async (form: FormData) => {
    status.say(null);
    const wanted = form.get('required') === 'on';
    if (wanted === category.qualificationRequired) {
      status.say(t('app.admin.unchanged'));
      return;
    }
    const changed = await unwrap(
      products.PATCH('/v1/plugins/products/equipment/categories/{resource_type_id}', {
        params: { path: { resource_type_id: category.id } },
        body: { qualification_required: wanted },
      }),
    );
    store((before) => ({ ...before, qualificationRequired: changed.qualification_required }));
    status.say(t('app.admin.saved'), true);
    props.reload();
  };

  return (
    <Section title={t('app.equipment.settings.qualifications')} status={status}>
      {!checked && (
        <Box sx={{ mb: 2 }}>
          <Notice
            kind="warning"
            action={
              <Button size="small" color="inherit" disabled={busy} onClick={() => void checkAgain()}>
                {t('app.equipment.settings.checkAgain')}
              </Button>
            }
          >
            {t('app.equipment.settings.notChecked')}
          </Notice>
        </Box>
      )}
      <Form
        key={String(category.qualificationRequired)}
        label={t('app.equipment.settings.qualifications')}
        submit={t('app.save')}
        onSubmit={save}
      >
        <CheckboxField
          name="required"
          label={t('app.equipment.settings.everyItem')}
          hint={t('app.equipment.settings.everyItemHint')}
          defaultChecked={category.qualificationRequired}
        />
      </Form>
    </Section>
  );
}

/** The category's items with limits or opening hours of their own, and a way to another item's. */
function OwnItemsSection(props: { category: EquipmentCategory; type: BookingTypeOut; tree: ApiState<EquipmentTree> }) {
  const { t, tag } = useI18n();
  const status = useStatus();
  const navigate = useNavigate();
  const { tree } = props;
  const items = [...(tree.data?.items.values() ?? [])]
    .filter((item) => item.categoryId === props.category.id)
    .sort((a, b) => a.name.localeCompare(b.name, tag));
  const limited = limitedItems(props.type.rules);
  const own = items.filter((item) => limited.has(item.id) || item.calendarId !== null);
  const list = new Intl.ListFormat(tag, { type: 'conjunction' });

  return (
    <Section title={t('app.equipment.settings.ownItems')} status={status}>
      <Loaded loading={tree.loading && !tree.data} problem={tree.data ? null : tree.problem} reload={tree.reload}>
        {own.length === 0 ? (
          <Typography sx={{ color: 'text.secondary', mb: 2.5 }}>{t('app.equipment.settings.noOwnItems')}</Typography>
        ) : (
          <Rows sx={{ mb: 2.5 }}>
            {own.map((item) => (
              <li key={item.id}>
                <Box sx={{ flex: '1 1 0', minWidth: 0, overflowWrap: 'anywhere' }}>
                  <MuiLink
                    component={Link}
                    to={{ search: `?${new URLSearchParams({ item: item.id })}` }}
                    sx={{ fontWeight: 600, color: 'text.primary' }}
                  >
                    {item.name}
                  </MuiLink>{' '}
                  <Typography component="span" variant="body2" sx={{ display: 'block', color: 'text.secondary' }}>
                    {list.format([
                      ...(limited.has(item.id) ? [t('app.equipment.settings.ownLimits')] : []),
                      ...(item.calendarId !== null ? [t('app.equipment.settings.ownOpeningHours')] : []),
                    ])}
                  </Typography>
                </Box>
              </li>
            ))}
          </Rows>
        )}
        {items.length > 0 && (
          <Form
            label={t('app.equipment.settings.openItem')}
            submit={t('app.equipment.settings.openItem')}
            onSubmit={async (data) => {
              navigate({ search: `?${new URLSearchParams({ item: String(data.get('item') ?? '') })}` });
            }}
          >
            <SelectField
              name="item"
              label={t('app.equipment.settings.item')}
              options={items.map((item) => ({ value: item.id, label: item.name }))}
            />
          </Form>
        )}
      </Loaded>
    </Section>
  );
}
