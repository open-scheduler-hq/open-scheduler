/**
 * What stands in a page's place until it can be drawn: while the app starts, while the page's script comes, while the
 * shell is read. Always the grey lines the page's own reading shows next (`Loaded`), so it all looks like one wait.
 * `wide`: with the edges of a product's page.
 */
import { Loaded } from './loaded';
import { Main, WideMain } from './page';

export function LoadingPage(props: { wide?: boolean }) {
  const Room = props.wide ? WideMain : Main;
  return (
    <Room>
      <Loaded loading problem={null} reload={() => undefined}>
        {null}
      </Loaded>
    </Room>
  );
}
