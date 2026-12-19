/** The product switcher in the header (M10 spec §2.4): shown when the person sees more than one product. */
import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';
import { keyOrText } from '../plugins/load';
import { productBase } from '../products/addresses';
import { useShell } from '../products/shell-data';
import { Disclosure } from './disclosure';
import { useCurrentProduct } from './sidebar';

export function ProductSwitcher() {
  const { t } = useI18n();
  const shell = useShell();
  const current = useCurrentProduct(shell);
  if (!shell || shell.shown.length < 2 || !current) return null;
  return (
    <Disclosure
      label={keyOrText(t, current.product.name)}
      ariaLabel={t('app.nav.switchProduct', { product: keyOrText(t, current.product.name) })}
      className="product-switcher"
    >
      <ul className="menu-list">
        {shell.shown.map((item) => (
          <li key={item.product.id}>
            <Link
              to={productBase(shell.organization, item.product.id)}
              aria-current={item.product.id === current.product.id ? 'true' : undefined}
            >
              {keyOrText(t, item.product.name)}
            </Link>
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}
