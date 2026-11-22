/**
 * One cell of a CSV file, written so a spreadsheet can't run it as a formula. Excel and similar programs treat a cell that begins
 * with =, +, - or @ (or a tab / carriage return) as a formula, and student names and other typed-in text end up in exports, so a
 * name like =HYPERLINK("http://evil","click") would run when an admin opens the file. Such text gets a leading apostrophe, which
 * makes the spreadsheet show it as plain text. Real numbers (and text that is just a number, like +233241234567) are left alone.
 */
export function csvCell(value: unknown): string {
  let s = value == null ? "" : String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(s) && !/^[-+]?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The reverse of csvCell's protection, for reading such a file back in: a leading apostrophe that csvCell added in front of =, +, -,
 *  @, a tab or a carriage return is removed, so text like "-3x + 5" survives an export and a re-import unchanged. */
export function csvUnformula(cell: string): string {
  return /^'[=+\-@\t\r]/.test(cell) ? cell.slice(1) : cell;
}

/** A row of cells joined into one CSV line. */
export function csvRow(cells: unknown[]): string {
  return cells.map(csvCell).join(",");
}
