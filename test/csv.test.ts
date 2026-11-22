import { describe, it, expect } from "vitest";
import { parseCsvRows } from "../shared/csv.ts";

describe("reading CSV text", () => {
  it("splits plain rows and cells, with either kind of line ending", () => {
    expect(parseCsvRows("a,b,c\n1,2,3\r\n4,5,6")).toEqual([["a", "b", "c"], ["1", "2", "3"], ["4", "5", "6"]]);
  });

  it("keeps a comma inside quotes in the same cell instead of shifting the columns", () => {
    expect(parseCsvRows('email,name,class\nkofi@school.edu,"Mensah, Kofi",JHS 1A')).toEqual([
      ["email", "name", "class"],
      ["kofi@school.edu", "Mensah, Kofi", "JHS 1A"],
    ]);
  });

  it("reads doubled quotes as one quote, and a line break inside quotes as part of the cell", () => {
    expect(parseCsvRows('a,b\n"He said ""hi""","line 1\nline 2"')).toEqual([["a", "b"], ['He said "hi"', "line 1\nline 2"]]);
  });

  it("ignores a byte-order mark at the start (Excel's 'CSV UTF-8')", () => {
    expect(parseCsvRows("﻿email,class\nx@y.edu,A")[0]).toEqual(["email", "class"]);
  });

  it("drops empty rows, keeps empty cells, and handles a last row with no line ending", () => {
    expect(parseCsvRows("a,b,c\n\n,,\n1,,3\n")).toEqual([["a", "b", "c"], ["1", "", "3"]]);
    expect(parseCsvRows("a,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("returns nothing for empty text", () => {
    expect(parseCsvRows("")).toEqual([]);
  });
});
