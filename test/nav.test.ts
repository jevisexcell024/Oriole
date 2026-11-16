import { describe, it, expect } from "vitest";
import { Home } from "lucide-react";
import { activeItemKey, mobileSlots, searchPages, unreadBadge, initials, countUnread, pickShortcut, flatten, type NavItem, type NavSection } from "../src/lib/nav.ts";

const item = (key: string, to: string | undefined, label = key, extra: Partial<NavItem> = {}): NavItem => ({ key, to, label, icon: Home, ...extra });
const sections: NavSection[] = [
  { key: "top", items: [item("dash", "/admin/dashboard", "Dashboard")] },
  { key: "exam", label: "Examination", items: [item("exams", "/admin/exams", "Exams Library"), item("bank", "/admin/exams-library", "Question Bank"), item("sched", "/admin/scheduler", "Scheduler"), item("results", "/admin/results", "Results")] },
  { key: "grade", label: "Grading", items: [item("grading", "/admin/grading", "Grading"), item("regrade", "/admin/regrades", "Regrades")] },
];
const items = flatten(sections);

describe("activeItemKey", () => {
  it("matches the page itself and anything below it", () => {
    expect(activeItemKey(items, "/admin/exams")).toBe("exams");
    expect(activeItemKey(items, "/admin/exams/abc123")).toBe("exams");
    expect(activeItemKey(items, "/admin/exams/abc123/analysis")).toBe("exams");
  });
  it("does not confuse a page with another that merely starts the same way", () => {
    expect(activeItemKey(items, "/admin/exams-library")).toBe("bank");
  });
  it("lights only the first when several labels lead to one page", () => {
    const dup = [item("a", "/x/plans", "Plans"), item("b", "/x/plans", "Licences")];
    expect(activeItemKey(dup, "/x/plans")).toBe("a");
  });
  it("is null off the list, and ignores disabled and outside links", () => {
    expect(activeItemKey(items, "/somewhere/else")).toBeNull();
    expect(activeItemKey([item("s", undefined, "Soon")], "/")).toBeNull();
    expect(activeItemKey([item("e", "/status", "Status", { external: true })], "/status")).toBeNull();
  });
});

describe("mobileSlots", () => {
  it("shows the first four pages", () => {
    expect(mobileSlots(items, "dash").map((i) => i.key)).toEqual(["dash", "exams", "bank", "sched"]);
  });
  it("gives the current page a slot, in place of the fourth", () => {
    expect(mobileSlots(items, "grading").map((i) => i.key)).toEqual(["dash", "exams", "bank", "grading"]);
  });
  it("skips pages that can't be opened", () => {
    const withLocked = [item("a", "/a"), item("b", undefined), item("c", "/c", "c", { locked: "in exam" }), item("d", "/d"), item("e", "/e"), item("f", "/f")];
    expect(mobileSlots(withLocked, null).map((i) => i.key)).toEqual(["a", "d", "e", "f"]);
  });
  it("leaves outside links out of the bar", () => {
    const withOutside = [item("a", "/a"), item("s", "/status", "Status", { external: true }), item("b", "/b"), item("c", "/c"), item("d", "/d")];
    expect(mobileSlots(withOutside, null).map((i) => i.key)).toEqual(["a", "b", "c", "d"]);
  });
  it("copes with fewer than four pages", () => {
    expect(mobileSlots([item("a", "/a")], "a").map((i) => i.key)).toEqual(["a"]);
  });
});

describe("searchPages", () => {
  it("lists the first few with nothing typed", () => {
    expect(searchPages(sections, "").length).toBe(7);
    expect(searchPages(sections, "", 3).length).toBe(3);
  });
  it("puts names that start with the text first, ignoring case and accents", () => {
    expect(searchPages(sections, "RES").map((e) => e.item.key)).toEqual(["results"]);
    expect(searchPages([{ key: "s", items: [item("p", "/p", "Paramètres")] }], "parametres").map((e) => e.item.key)).toEqual(["p"]);
  });
  it("finds words inside a name, and section names", () => {
    expect(searchPages(sections, "bank").map((e) => e.item.key)).toEqual(["bank"]);
    expect(searchPages(sections, "examination").map((e) => e.item.key)).toEqual(["exams", "bank", "sched", "results"]);
  });
  it("leaves out pages that can't be opened", () => {
    const s: NavSection[] = [{ key: "s", items: [item("a", "/a", "Alpha"), item("b", undefined, "Alpine"), item("c", "/c", "Alpaca", { locked: "x" })] }];
    expect(searchPages(s, "alp").map((e) => e.item.key)).toEqual(["a"]);
  });
  it("returns nothing when nothing matches", () => {
    expect(searchPages(sections, "zzzz")).toEqual([]);
  });
});

describe("small helpers", () => {
  it("caps the unread badge at 99+", () => {
    expect([0, 3, 99, 100, 250].map(unreadBadge)).toEqual(["", "3", "99", "99+", "99+"]);
  });
  it("makes initials", () => {
    expect(initials("Ama Boateng")).toBe("AB");
    expect(initials("kofi")).toBe("K");
    expect(initials("  Ama   Serwaa  Mensah ")).toBe("AS");
    expect(initials(undefined)).toBe("");
  });
  it("counts what is newer than the last time everything was marked seen", () => {
    const feed = [{ at: "2026-11-15T10:00:00Z" }, { at: "2026-11-14T10:00:00Z" }, { at: "" }];
    expect(countUnread(feed, "")).toBe(3);
    expect(countUnread(feed, "2026-11-15T00:00:00Z")).toBe(1);
    expect(countUnread(feed, "2026-11-16T00:00:00Z")).toBe(0);
  });
});

describe("pickShortcut", () => {
  it("takes the first wanted page the person can open", () => {
    const wanted = [{ key: "grading", text: "g" }, { key: "exams", text: "e" }];
    expect(pickShortcut(wanted, items)?.target.key).toBe("grading");
    expect(pickShortcut(wanted, items.filter((i) => i.key !== "grading"))?.wish.text).toBe("e");
  });
  it("is null when none of them is available", () => {
    expect(pickShortcut([{ key: "nope" }], items)).toBeNull();
    expect(pickShortcut([{ key: "a" }], [item("a", "/a", "A", { locked: "x" })])).toBeNull();
  });
});
