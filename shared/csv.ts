/**
 * Reads CSV text into rows of cells. Handles what spreadsheet exports really contain: quoted cells with commas or line breaks
 * inside ("Mensah, Kofi"), doubled quotes ("" for one quote), Windows or Unix line endings, and a byte-order mark at the start.
 * Rows with nothing in them are dropped. Cells are returned as they are (not trimmed).
 */
export function parseCsvRows(text: string): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let cur: string[] = [];
  let field = "";
  let inQuotes = false;
  const endRow = () => {
    cur.push(field);
    field = "";
    if (cur.some((c) => c.trim() !== "")) rows.push(cur);
    cur = [];
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { cur.push(field); field = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && src[i + 1] === "\n") i++; endRow(); }
    else field += c;
  }
  if (field.length || cur.length) endRow();
  return rows;
}
