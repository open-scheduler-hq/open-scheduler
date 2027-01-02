/**
 * The button in a plan's bar that says which view the reader has, and its menu (M12 spec §5.1): the plan as it is, the
 * saved views, what can be done with the chosen one, and what a view consists of.
 */
import CheckOutlined from '@mui/icons-material/CheckOutlined';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import MenuItem from '@mui/material/MenuItem';
import type { ReactNode } from 'react';
import { MenuButton } from '../../ui/menu-button';
import type { SavedView, Views } from './use-views';
import type { T } from './words';

/** What opens over the page from the menu. */
export type ViewDialog = 'save' | 'saveAs' | 'manage' | 'columns' | 'sort' | 'color';

export function ViewMenu(props: {
  t: T;
  views: Views;
  /** The chosen one; none: the plan as it is. */
  chosen: SavedView | undefined;
  /** Whether something in it isn't saved. */
  changed: boolean;
  /** Whether the bar has room for the view's name. */
  roomy: boolean;
  /** "Critical path", where the bar has no button for it. */
  critical: { on: boolean; toggle(): void } | null;
  onChoose(id: string | null): void;
  onSave(): void;
  onDiscard(): void;
  onDialog(dialog: ViewDialog): void;
}) {
  const { t, views, chosen, changed } = props;
  const all = t('app.gantt.view.all');
  const name = chosen?.name ?? all;
  const named = props.roomy && chosen !== undefined;
  const button = (
    <MenuButton
      ariaLabel={t(changed ? 'app.gantt.view.changed' : 'app.gantt.view.named', { name })}
      label={
        <Box
          component="span"
          sx={{ maxWidth: '13rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        >
          {named ? t('app.gantt.view.named', { name }) : t('app.gantt.view.button')}
        </Box>
      }
    >
      {(close) => {
        const entry = (key: string, label: ReactNode, run: () => void) => (
          <MenuItem
            key={key}
            // As far in as what has the sign before it.
            sx={{ pl: 4.75 }}
            onClick={() => {
              close();
              run();
            }}
          >
            {label}
          </MenuItem>
        );
        /** One that is on or not: the sign stands before it. */
        const marked = (key: string, role: string, on: boolean, label: string, run: () => void, after?: string) => (
          <MenuItem
            key={key}
            role={role}
            aria-checked={on}
            selected={on && role === 'menuitemradio'}
            sx={{ gap: 1, pl: 1.25 }}
            onClick={() => {
              close();
              run();
            }}
          >
            <CheckOutlined fontSize="small" sx={{ flex: 'none', visibility: on ? 'visible' : 'hidden' }} />
            <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {label}
            </Box>
            {after && (
              <Box component="span" sx={{ flex: 'none', color: 'text.secondary', fontSize: '0.8125rem' }}>
                {after}
              </Box>
            )}
          </MenuItem>
        );
        const view = ({ id, name: called, shared }: SavedView) =>
          marked(
            id,
            'menuitemradio',
            id === chosen?.id,
            called,
            () => props.onChoose(id),
            shared ? t('app.gantt.view.shared') : undefined,
          );
        const line = (key: string) => <Divider key={key} component="li" role="separator" />;
        return [
          marked('all', 'menuitemradio', !chosen, all, () => props.onChoose(null)),
          ...views.list.filter(({ shared }) => !shared).map(view),
          ...views.list.filter(({ shared }) => shared).map(view),
          ...(views.phase === 'failed' ? [entry('again', t('app.gantt.view.readAgain'), views.read)] : []),
          line('saving'),
          ...(changed && chosen?.can_change
            ? [entry('save', t('app.gantt.view.save', { name: chosen.name }), props.onSave)]
            : []),
          ...(changed ? [entry('discard', t('app.gantt.view.discard'), props.onDiscard)] : []),
          entry('saveAs', t('app.gantt.view.saveAs'), () => props.onDialog('saveAs')),
          ...(chosen?.can_change ? [entry('manage', t('app.gantt.view.manage'), () => props.onDialog('manage'))] : []),
          line('parts'),
          entry('columns', t('app.gantt.view.columns'), () => props.onDialog('columns')),
          entry('sort', t('app.gantt.view.sort'), () => props.onDialog('sort')),
          entry('color', t('app.gantt.view.color'), () => props.onDialog('color')),
          ...(props.critical
            ? [
                marked('critical', 'menuitemcheckbox', props.critical.on, t('app.gantt.chart.critical'), () =>
                  props.critical?.toggle(),
                ),
              ]
            : []),
        ];
      }}
    </MenuButton>
  );
  // In a full bar it is the name that gives way, cut with dots.
  return (
    <Box
      data-view
      sx={{ position: 'relative', display: 'flex', flex: named ? '0 1 auto' : 'none', minWidth: named ? '8rem' : 0 }}
    >
      {button}
      {changed && (
        <Box
          component="span"
          sx={{
            position: 'absolute',
            top: -4,
            right: -4,
            width: 11,
            height: 11,
            border: 2,
            borderColor: 'background.paper',
            borderRadius: '50%',
            bgcolor: 'primary.main',
            pointerEvents: 'none',
          }}
        />
      )}
    </Box>
  );
}
