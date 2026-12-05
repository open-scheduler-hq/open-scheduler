/**
 * Bryntum's single modules, imported by path so a bundle takes only what the elements use (the package entry
 * re-exports every class, with side effects). Their types are the package's.
 */
declare module '@bryntum/grid-community/lib/Grid/view/Grid.js' {
  import { Grid } from '@bryntum/grid-community';
  export default Grid;
}

declare module '@bryntum/calendar-community/lib/Calendar/view/Calendar.js' {
  import { Calendar } from '@bryntum/calendar-community';
  export default Calendar;
}
