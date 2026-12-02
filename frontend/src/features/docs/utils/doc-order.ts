/**
 * Keeps things in the order they were in before, with new ones first. The server puts the document
 * that was edited last first, so otherwise the list would move while someone is writing.
 */
export function keepOrder<T extends { id: string }>(
  items: readonly T[],
  before: readonly string[],
): T[] {
  const places = new Map(before.map((id, index) => [id, index]));
  const placeOf = (item: T) => places.get(item.id) ?? -1;
  return [...items].sort((a, b) => placeOf(a) - placeOf(b));
}
