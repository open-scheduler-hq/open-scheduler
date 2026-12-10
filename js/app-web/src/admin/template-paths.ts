/** Places in a template document, for texts about it (part H1 plan, Task 8; M9 part B). */

type Path = readonly (string | number)[];

/** Where in the template document `path` (a validation item's) points, or null when it isn't inside the document. */
export function inDocument(path: Path): (string | number)[] | null {
  const field = path[0] === 'body' ? path.slice(1) : path;
  return field[0] === 'template' && field.length > 1 ? field.slice(1) : null;
}
