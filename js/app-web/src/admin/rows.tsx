/** How an editor of several rows looks (a calendar's holidays, a type's fields): each row in a frame of its own. */

/** For a `FieldGroup`: a frame around it, its legend inside, above everything. */
export const FRAMED = {
  border: '1px solid',
  borderColor: 'divider',
  borderRadius: '10px',
  px: 2,
  pt: 1.5,
  pb: 2,
  // A fieldset draws its legend into its edge; as a float it stands in the box like any heading.
  '& > legend': { float: 'left', width: '100%', p: 0, mb: 1.25 },
  '& > legend + *': { clear: 'both' },
} as const;
