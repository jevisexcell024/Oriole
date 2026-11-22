import type { Exam } from "../shared/types.ts";

/**
 * The exam as a STUDENT is allowed to see it. The stored exam also holds the Safe Exam Browser keys: the secrets the server uses
 * to tell a genuine Safe Exam Browser from an ordinary browser. They must never be sent to a student's browser, or a student could
 * read them and fake that check (see server/seb.ts). Everything the exam pages need (whether SEB is required, the launch link, the
 * other lockdown settings) is kept.
 */
export function examForStudent<T extends Exam>(exam: T): T {
  const ld = exam.lockdown;
  if (!ld) return exam;
  return { ...exam, lockdown: { ...ld, sebConfigKeys: [], sebBrowserExamKeys: [] } };
}
