const MAX_CELLS = 5000;

/** Reads separated values. Quoted ones can contain the separator, line breaks and "" for a quote. */
export function parseDelimited(text: string, separator: string): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  // A quoted value has ended, so the next thing must be a separator.
  let closed = false;
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character !== '"') {
        value += character;
      } else if (source[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (character === separator || character === "\n") {
      row.push(value);
      value = "";
      closed = false;
      if (character === "\n") {
        rows.push(row);
        row = [];
      }
    } else if (closed) {
      return null;
    } else if (character === '"' && !value) {
      quoted = true;
    } else {
      value += character;
    }
  }
  if (quoted) return null;
  if (value || row.length || closed) rows.push([...row, value]);
  return rows;
}

/**
 * The table in some plain text, from a spreadsheet or a CSV file. Null if it is ordinary text: a
 * table has at least 2 rows and 2 columns, and the same number of values in every row.
 */
export function tableFromText(text: string, allowCommas: boolean): string[][] | null {
  for (const separator of allowCommas ? ["\t", ",", ";"] : ["\t"]) {
    if (!text.includes(separator)) continue;
    const rows = parseDelimited(text, separator);
    if (!rows || rows.length < 2 || rows[0].length < 2) continue;
    if (rows.length * rows[0].length > MAX_CELLS) continue;
    if (rows.every((row) => row.length === rows[0].length)) return rows;
  }
  return null;
}

/** As HTML, so it is pasted the same way as a table copied from a spreadsheet. */
export function tableHtml(rows: string[][]): string {
  const table = document.createElement("table");
  for (const values of rows) {
    const row = table.insertRow();
    for (const value of values) {
      const cell = row.insertCell();
      for (const line of value.split("\n")) {
        const paragraph = document.createElement("p");
        paragraph.textContent = line;
        cell.append(paragraph);
      }
    }
  }
  return table.outerHTML;
}
