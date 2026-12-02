/** For each list in a .doc file, by its number: whether each of its levels is numbered. */
export type ListKinds = Map<number, boolean[]>;

const LEVELS = 9;
const BULLET = 23;
const NO_NUMBER = 255;

/**
 * Reads which lists are numbered, from the tables called PlfLst and PlfLfo in Microsoft's
 * [MS-DOC]. `word` is the WordDocument stream, and `table` is the table stream it uses. Reading
 * past the end of either throws an error, so a damaged file cannot make this run on.
 */
export function readListKinds(word: Uint8Array, table: Uint8Array): ListKinds {
  const header = new DataView(word.buffer, word.byteOffset, word.byteLength);
  const data = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const listsAt = header.getUint32(738, true);
  const listsLength = header.getUint32(742, true);
  const usesAt = header.getUint32(746, true);
  const usesLength = header.getUint32(750, true);
  const kinds: ListKinds = new Map();
  if (!listsLength || !usesLength) return kinds;

  // The lists, then the levels of all of them.
  const lists = new Map<number, boolean[]>();
  let levelAt = listsAt + listsLength;
  for (let index = 0; index < data.getUint16(listsAt, true); index += 1) {
    const listAt = listsAt + 2 + index * 28;
    const isSimple = (data.getUint8(listAt + 26) & 1) !== 0;
    const levels: boolean[] = [];
    for (let level = 0; level < (isSimple ? 1 : LEVELS); level += 1) {
      const format = data.getUint8(levelAt + 4);
      levels.push(format !== BULLET && format !== NO_NUMBER);
      // Its formatting comes next, and then the text of its number or bullet.
      levelAt += 28 + data.getUint8(levelAt + 24) + data.getUint8(levelAt + 25);
      levelAt += 2 + data.getUint16(levelAt, true) * 2;
    }
    lists.set(data.getUint32(listAt, true), levels);
  }

  // Paragraphs refer to these by their position, starting at 1.
  for (let index = 0; index < data.getUint32(usesAt, true); index += 1) {
    const levels = lists.get(data.getUint32(usesAt + 4 + index * 16, true));
    if (levels) kinds.set(index + 1, levels);
  }
  return kinds;
}
