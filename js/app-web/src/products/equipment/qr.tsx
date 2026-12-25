/**
 * The QR codes of all items or of a site's or group's (`?qr=all|<node id>`, M10 spec §6.3), to print: Advanced's sheet
 * (`QrSheet`) with its paper, Print and loopback warning, under Equipment's words. Over 500 codes the server refuses
 * the sheet (`qr.too_many`), and the page says to print a site or a group at a time. A group is named with the groups
 * above it, joined by " / " as the Catalogue names a place.
 */
import Typography from '@mui/material/Typography';
import { useId } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { groupsOf, QrSheet } from '../../admin/qr-sheet';
import { unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { SelectField } from '../../ui/field';
import type { CatalogueViewProps } from './catalogue';
import { PLACE_SEPARATOR } from './tree';

const ALL = 'all';

export function QrView(props: CatalogueViewProps) {
  const { t } = useI18n();
  const { library } = useClients();
  const { pathname } = useLocation();
  const [params, setParams] = useSearchParams();
  const titleId = useId();
  const asked = params.get('qr') ?? ALL;
  const node = asked === ALL || asked === '' ? null : asked;
  const nodes = useApi(
    (signal) =>
      unwrap(
        library.GET('/v1/workspaces/{workspace_id}/nodes', {
          params: { path: { workspace_id: props.workspace } },
          signal,
        }),
      ),
    [library, props.workspace],
  );
  const groups = groupsOf(nodes.data ?? [], PLACE_SEPARATOR);
  return (
    <section className="equipment-qr" aria-labelledby={titleId}>
      <p className="back-link">
        <Link to={pathname}>{t('app.equipment.qr.back')}</Link>
      </p>
      <h2 id={titleId}>{t('app.equipment.admin.qr')}</h2>
      <QrSheet workspace={props.workspace} node={node}>
        <Typography>{t('app.equipment.qr.intro')}</Typography>
        <SelectField
          name="part"
          label={t('app.equipment.qr.part')}
          options={[
            { value: '', label: t('app.equipment.qr.all') },
            ...groups.map((group) => ({ value: group.id, label: group.name })),
          ]}
          value={node ?? ''}
          onChange={(value) => setParams({ qr: value || ALL }, { replace: true })}
        />
      </QrSheet>
    </section>
  );
}
