/** The addresses of Gantt plans' pages (M12 spec §5.1). */
import { productBase } from '../addresses';
import { GANTT } from './data';

/** Plans (`?plan=<id>`, `?plan=new`, or the list without a query). */
export const plansHref = (organization: string, plan?: string) =>
  `${productBase(organization, GANTT)}${plan === undefined ? '' : `?plan=${encodeURIComponent(plan)}`}`;
