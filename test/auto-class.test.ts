import { describe, it, expect } from "vitest";
import { placeStudentsInClasses, addStudentToClass, removeFromClassNamed, classKey } from "../server/autoClass.ts";
import type { ClassGroup, Registration } from "../shared/types.ts";

const AT = "2026-11-20T10:00:00Z";
const cls = (over: Partial<ClassGroup>): ClassGroup => ({ id: "c1", tenantId: "T1", name: "JHS 1A", memberIds: [], assignments: [], createdAt: AT, ...over });

describe("putting students into the class on their profile", () => {
  it("makes the class when the school has none by that name, and puts the student in it", () => {
    const data = { classes: [] as ClassGroup[], registrations: [] as Registration[] };
    const r = placeStudentsInClasses(data, "T1", [{ id: "s1", studentClass: "JHS 1A" }], AT);
    expect(data.classes).toHaveLength(1);
    expect(data.classes[0]).toMatchObject({ name: "JHS 1A", tenantId: "T1", memberIds: ["s1"] });
    expect(r.createdClasses).toHaveLength(1);
    expect(r.placed).toBe(1);
    expect(r.changedClasses).toEqual(data.classes);
  });

  it("puts everyone with the same class in one class, whatever the capital letters or spacing", () => {
    const data = { classes: [] as ClassGroup[], registrations: [] as Registration[] };
    const r = placeStudentsInClasses(data, "T1", [
      { id: "s1", studentClass: "JHS 1A" }, { id: "s2", studentClass: "jhs  1a " }, { id: "s3", studentClass: "JHS 1B" },
    ], AT);
    expect(data.classes.map((c) => c.name).sort()).toEqual(["JHS 1A", "JHS 1B"]);
    expect(data.classes.find((c) => c.name === "JHS 1A")!.memberIds).toEqual(["s1", "s2"]);
    expect(r.createdClasses).toHaveLength(2);
  });

  it("uses a class that already exists instead of making a second one, and does not add a student twice", () => {
    const existing = cls({ memberIds: ["s1"] });
    const data = { classes: [existing], registrations: [] as Registration[] };
    const r = placeStudentsInClasses(data, "T1", [{ id: "s1", studentClass: "jhs 1a" }, { id: "s2", studentClass: "JHS 1A" }], AT);
    expect(data.classes).toHaveLength(1);
    expect(existing.memberIds).toEqual(["s1", "s2"]);
    expect(r.createdClasses).toHaveLength(0);
    expect(r.placed).toBe(1);
  });

  it("running it again changes nothing", () => {
    const data = { classes: [] as ClassGroup[], registrations: [] as Registration[] };
    const students = [{ id: "s1", studentClass: "JHS 1A" }];
    placeStudentsInClasses(data, "T1", students, AT);
    const again = placeStudentsInClasses(data, "T1", students, AT);
    expect(again.placed).toBe(0);
    expect(again.changedClasses).toEqual([]);
    expect(data.classes).toHaveLength(1);
    expect(data.classes[0].memberIds).toEqual(["s1"]);
  });

  it("never uses another school's class with the same name", () => {
    const other = cls({ id: "cX", tenantId: "T2" });
    const data = { classes: [other], registrations: [] as Registration[] };
    placeStudentsInClasses(data, "T1", [{ id: "s1", studentClass: "JHS 1A" }], AT);
    expect(other.memberIds).toEqual([]);
    expect(data.classes).toHaveLength(2);
    expect(data.classes.find((c) => c.tenantId === "T1")!.memberIds).toEqual(["s1"]);
  });

  it("skips students with no class, and makes empty classes for names that have no student yet", () => {
    const data = { classes: [] as ClassGroup[], registrations: [] as Registration[] };
    const r = placeStudentsInClasses(data, "T1", [{ id: "s1" }, { id: "s2", studentClass: "   " }], AT, ["Form 3", "form 3", "Form 4"]);
    expect(data.classes.map((c) => c.name).sort()).toEqual(["Form 3", "Form 4"]);
    expect(data.classes.every((c) => c.memberIds.length === 0)).toBe(true);
    expect(r.placed).toBe(0);
  });

  it("signs a student up for the exams the class already has, and does not double-register", () => {
    const existing = cls({ assignments: [{ examId: "e1", scheduledStart: "2026-12-01T09:00:00Z", assignedAt: AT }, { examId: "e2", scheduledStart: null, assignedAt: AT }] });
    const already = { id: "r0", examId: "e1", candidateId: "s1", status: "registered", approval: "confirmed", scheduledStart: null, systemCheckPassed: false } as Registration;
    const data = { classes: [existing], registrations: [already] };
    const r = placeStudentsInClasses(data, "T1", [{ id: "s1", studentClass: "JHS 1A" }], AT);
    expect(r.registrations.map((x) => x.examId)).toEqual(["e2"]);
    expect(data.registrations).toHaveLength(2);
    expect(r.registrations[0]).toMatchObject({ candidateId: "s1", tenantId: "T1", approval: "confirmed", status: "registered" });
  });

  it("addStudentToClass does nothing for a student already in the class", () => {
    const c = cls({ memberIds: ["s1"], assignments: [{ examId: "e1", scheduledStart: null, assignedAt: AT }] });
    const regs: Registration[] = [];
    expect(addStudentToClass(c, "s1", regs, "T1", AT)).toEqual([]);
    expect(regs).toHaveLength(0);
  });

  it("takes a student out of the class of the old name only, and only in their own school", () => {
    const a = cls({ id: "a", name: "JHS 1A", memberIds: ["s1", "s2"] });
    const sameNameOtherSchool = cls({ id: "x", tenantId: "T2", name: "JHS 1A", memberIds: ["s1"] });
    const b = cls({ id: "b", name: "JHS 1B", memberIds: ["s1"] });
    const classes = [a, sameNameOtherSchool, b];
    expect(removeFromClassNamed(classes, "T1", " jhs  1a ", "s1")).toBe(a);
    expect(a.memberIds).toEqual(["s2"]);
    expect(sameNameOtherSchool.memberIds).toEqual(["s1"]);
    expect(b.memberIds).toEqual(["s1"]);
    expect(removeFromClassNamed(classes, "T1", "JHS 1A", "s1")).toBeNull(); // no longer a member
    expect(removeFromClassNamed(classes, "T1", "", "s1")).toBeNull();
    expect(removeFromClassNamed(classes, "T1", undefined, "s1")).toBeNull();
    expect(removeFromClassNamed(classes, "T1", "Nonexistent", "s1")).toBeNull();
  });

  it("classKey ignores case and extra spaces", () => {
    expect(classKey("  Grade   10 B ")).toBe("grade 10 b");
  });
});
