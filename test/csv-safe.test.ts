import { describe, it, expect } from "vitest";
import { csvCell, csvRow, csvUnformula } from "../shared/csvSafe.ts";
import { parseCsvRows } from "../shared/csv.ts";

describe("writing CSV cells that a spreadsheet can't run as formulas", () => {
  it("puts an apostrophe in front of text that starts like a formula", () => {
    for (const bad of ['=HYPERLINK("http://evil","x")', "+1+1", "-2+3", "@SUM(A1:A9)", "\tcmd", "\rcmd", "=cmd|' /C calc'!A0"]) {
      expect(csvCell(bad).replace(/^"/, "").startsWith("'")).toBe(true);
    }
  });

  it("leaves ordinary text, real numbers and plain numeric text alone", () => {
    expect(csvCell("Kofi Mensah")).toBe("Kofi Mensah");
    expect(csvCell(42)).toBe("42");
    expect(csvCell(-3.5)).toBe("-3.5");
    expect(csvCell("-3.5")).toBe("-3.5");
    expect(csvCell("+233241234567")).toBe("+233241234567");
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
  });

  it("quotes cells with commas, quotes or line breaks, and still protects them", () => {
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(csvCell('=A1,"x"')).toBe(`"'=A1,""x"""`);
  });

  it("round-trips through the reader: protection added on export is taken off again on import", () => {
    const original = ["-3x + 5 = 2", "=1+1", "@home", "plain", "+233 24 123"];
    const csv = csvRow(original);
    const back = parseCsvRows(csv)[0].map(csvUnformula);
    expect(back).toEqual(original);
  });

  it("only takes off an apostrophe that csvCell could have added", () => {
    expect(csvUnformula("'tis the season")).toBe("'tis the season");
    expect(csvUnformula("'=SUM(1)")).toBe("=SUM(1)");
    expect(csvUnformula("''=x")).toBe("''=x");
  });
});
