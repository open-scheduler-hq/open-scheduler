/** People's pages and Locations, for the routes: their script comes when one is opened (routing/on-demand.tsx). */
import { pagesOf } from '../routing/on-demand';

const people = pagesOf(() => import('./area'), { wide: true });

export const ImportPage = people((pages) => pages.ImportPage);
export const ListsPage = people((pages) => pages.ListsPage);
export const LocationsPage = people((pages) => pages.LocationsPage);
export const NewPersonPage = people((pages) => pages.NewPersonPage);
export const PeoplePage = people((pages) => pages.PeoplePage);
export const PersonPage = people((pages) => pages.PersonPage);
