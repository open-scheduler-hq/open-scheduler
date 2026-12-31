/**
 * What stands in a page's place until it can be drawn: while the app starts, while the page's script comes, while the
 * shell is read. Always the grey lines the page's own reading shows next (`Loaded`), so it all looks like one wait.
 */
import { Loaded } from './loaded';
import { Main } from './page';

export function LoadingPage() {
  return (
    <Main>
      <Loaded loading problem={null} reload={() => undefined}>
        {null}
      </Loaded>
    </Main>
  );
}
