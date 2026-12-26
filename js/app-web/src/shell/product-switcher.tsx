/**
 * The product the person is in, in the header (M10 spec §2.4): a menu to switch when they see more than one; on a phone
 * its name otherwise, since there no sidebar says it.
 */
import CheckOutlined from '@mui/icons-material/CheckOutlined';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import MenuItem from '@mui/material/MenuItem';
import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';
import { nameOf } from '../plugins/load';
import { productBase } from '../products/addresses';
import type { Shell, ShownProduct } from '../products/shell-data';
import { MenuButton } from '../ui/menu-button';
import { NavIcon, productIcon } from './icons';
import { useNarrow } from './narrow';
import { SwitcherName } from './switcher-name';

export function ProductSwitcher(props: { shell: Shell; current: ShownProduct }) {
  const { t } = useI18n();
  const { shell, current } = props;
  const name = nameOf(t, current.product.name, 'product');
  const narrow = useNarrow();
  return (
    <MenuButton
      look="quiet"
      // On a phone the name needs the room: "Ressourcenplanung" beside approvals, the bell and the person.
      icon={!narrow && <NavIcon name={productIcon(current)} />}
      ariaLabel={t('app.nav.switchProduct', { product: name })}
      label={<SwitcherName sx={{ fontWeight: 600 }}>{name}</SwitcherName>}
    >
      {(close) =>
        shell.shown.map((item) => {
          const here = item.product.id === current.product.id;
          return (
            <MenuItem
              key={item.product.id}
              component={Link}
              to={productBase(shell.organization, item.product.id)}
              selected={here}
              aria-current={here ? 'true' : undefined}
              onClick={close}
            >
              <ListItemIcon>
                <NavIcon name={productIcon(item)} fontSize="small" />
              </ListItemIcon>
              <ListItemText primary={nameOf(t, item.product.name, 'product')} />
              {here && <CheckOutlined fontSize="small" color="primary" />}
            </MenuItem>
          );
        })
      }
    </MenuButton>
  );
}
