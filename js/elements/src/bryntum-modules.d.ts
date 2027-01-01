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

declare module '@bryntum/gantt-community/lib/Gantt/view/Gantt.js' {
  import { Gantt } from '@bryntum/gantt-community';
  export default Gantt;
}

declare module '@bryntum/core-community/lib/Core/widget/DateField.js' {
  import { DateField } from '@bryntum/core-community';
  export default DateField;
}
