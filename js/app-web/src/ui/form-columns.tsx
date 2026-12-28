/**
 * A long form in two columns where its page has room for them, and else under each other. Its parts keep their order in
 * the page, so Tab and a screen reader go through one part after the other; what sends it stands under them all.
 *
 *     <LongForm>
 *       <Form …>
 *         <FormColumns>
 *           <FormPart>…</FormPart>
 *           <FormPart>…</FormPart>
 *         </FormColumns>
 *       </Form>
 *     </LongForm>
 */
import { styled } from '@mui/material/styles';

/** From a laptop's 1366 px on, beside the side bar and the administration's names; and in a dialog of `md`. */
export const TWO = '@container long-form (min-width: 50rem)';

/** Around the form, so that the form can be as wide as its columns. */
export const LongForm = styled('div')({
  container: 'long-form / inline-size',
  '& > form': { [TWO]: { maxWidth: 'none' } },
});

export const FormColumns = styled('div')({
  display: 'grid',
  gap: 18,
  [TWO]: {
    // The first never narrower than a form of one column, which a line of a week's hours needs.
    gridTemplateColumns: 'minmax(28rem, 1fr) minmax(0, 1fr)',
    gap: '32px 24px',
    alignItems: 'start',
  },
});

/** Fields under each other, as in a form of one column. */
export const FormPart = styled('div')({ display: 'grid', gap: 18, minWidth: 0, '& > *': { minWidth: 0 } });
