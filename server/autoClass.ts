// Puts students into the class named on their profile ("Class" column of the roster / student import / student record).
// If the school has no class with that name yet, it is created. Matching ignores capital letters and extra spaces, so
// "jhs 1a" and "JHS  1A" are the same class. A student is only ever ADDED to a class here, never taken out of one.
//
// The helpers work on the in-memory lists and say what they changed; the caller saves the changed classes and new
// registrations (db.upsert) and sends any e-mails.
import { nanoid } from "nanoid";
import type { ClassGroup, Registration, User } from "../shared/types.ts";

export const classKey = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

/** Adds the student to the class and signs them up for every exam the class already has. Returns the new registrations. */
export function addStudentToClass(cls: ClassGroup, studentId: string, registrations: Registration[], tenantId: string | undefined, at: string): Registration[] {
  if (cls.memberIds.includes(studentId)) return [];
  cls.memberIds.push(studentId);
  const created: Registration[] = [];
  for (const assignment of cls.assignments) {
    if (registrations.some((r) => r.examId === assignment.examId && r.candidateId === studentId)) continue;
    const reg: Registration = {
      id: nanoid(10), tenantId, examId: assignment.examId, candidateId: studentId,
      status: "registered", approval: "confirmed",
      scheduledStart: assignment.scheduledStart, systemCheckPassed: false, createdAt: at,
    };
    registrations.push(reg);
    created.push(reg);
  }
  return created;
}

/** Takes the student out of the class of that name in their school (used when their class on the profile is changed or cleared).
 *  Their exam sign-ups are left alone. Returns the class if it changed, otherwise null. */
export function removeFromClassNamed(classes: ClassGroup[], tenantId: string | undefined, name: string | undefined, studentId: string): ClassGroup | null {
  const key = classKey(name ?? "");
  if (!key) return null;
  const cls = classes.find((c) => c.tenantId === tenantId && classKey(c.name) === key);
  if (!cls || !cls.memberIds.includes(studentId)) return null;
  cls.memberIds = cls.memberIds.filter((id) => id !== studentId);
  return cls;
}

export interface AutoClassResult {
  /** Classes that did not exist and were made. */
  createdClasses: ClassGroup[];
  /** Every class that was made or got a new member (the ones to save). */
  changedClasses: ClassGroup[];
  /** Exam sign-ups made because a student joined a class that already had exams. */
  registrations: Registration[];
  /** How many students were newly put into a class. */
  placed: number;
}

/**
 * For each student with a class on their profile, finds (or creates) that class in the student's school and adds them.
 * `classNames` can also carry class names with no student yet (a roster entry nobody has signed in for) so the class exists.
 */
export function placeStudentsInClasses(
  data: { classes: ClassGroup[]; registrations: Registration[] },
  tenantId: string | undefined,
  students: Pick<User, "id" | "studentClass">[],
  at: string,
  classNames: string[] = [],
): AutoClassResult {
  const result: AutoClassResult = { createdClasses: [], changedClasses: [], registrations: [], placed: 0 };
  const byKey = new Map<string, ClassGroup>();
  for (const c of data.classes) if (c.tenantId === tenantId) { const k = classKey(c.name); if (k && !byKey.has(k)) byKey.set(k, c); }
  const changed = new Set<ClassGroup>();

  const classFor = (rawName: string | undefined): ClassGroup | null => {
    const name = (rawName ?? "").trim().replace(/\s+/g, " ");
    if (!name) return null;
    const key = classKey(name);
    let cls = byKey.get(key);
    if (!cls) {
      cls = { id: nanoid(10), tenantId, name, code: "", description: "", memberIds: [], assignments: [], createdAt: at, academicYearId: null };
      data.classes.push(cls);
      byKey.set(key, cls);
      result.createdClasses.push(cls);
      changed.add(cls);
    }
    return cls;
  };

  for (const n of classNames) classFor(n);
  for (const s of students) {
    const cls = classFor(s.studentClass);
    if (!cls || cls.memberIds.includes(s.id)) continue;
    result.registrations.push(...addStudentToClass(cls, s.id, data.registrations, tenantId, at));
    result.placed += 1;
    changed.add(cls);
  }
  result.changedClasses = [...changed];
  return result;
}
