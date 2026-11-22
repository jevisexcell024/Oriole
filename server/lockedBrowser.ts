import crypto from "node:crypto";
import type { Request } from "express";
import type { Exam } from "../shared/types.ts";
import { ORIOLE_PROOF_HEADER, ORIOLE_VERSION_HEADER, compareVersions, orioleProofInput } from "../shared/orioleBrowser.ts";
import { absoluteUrl, verifySeb, type SebCheck } from "./seb.ts";

// Which locked-down browser an exam may be taken in: Safe Exam Browser, the Oriole Exam Browser (the Windows app in
// /oriole-browser), or either. The Oriole Browser proves itself the way Safe Exam Browser does — a hash tied to each request's
// address and a secret key — see shared/orioleBrowser.ts.

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}
function timingSafeEqHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** Checks that this request really came from the Oriole Exam Browser. `key` and `minVersion` come from the server's settings. */
export function checkOrioleBrowser(
  req: Pick<Request, "headers" | "originalUrl" | "protocol">,
  key: string | undefined,
  minVersion?: string,
): SebCheck {
  if (!key) return { ok: false, reason: "This exam requires the Oriole Browser, but no Oriole Browser key has been set up on the server. Contact your administrator." };
  const proof = String(req.headers[ORIOLE_PROOF_HEADER] ?? "").toLowerCase();
  const version = String(req.headers[ORIOLE_VERSION_HEADER] ?? "").trim();
  if (!proof || !version) return { ok: false, reason: "This exam must be opened in the Oriole Browser." };
  if (!timingSafeEqHex(sha256Hex(orioleProofInput(absoluteUrl(req as Request), key)), proof)) {
    return { ok: false, reason: "The Oriole Browser could not be verified. Make sure you are using the Oriole Browser installed by your school." };
  }
  if (minVersion && compareVersions(version, minVersion) < 0) {
    return { ok: false, reason: `Your Oriole Browser (${version}) is out of date. Please update it to version ${minVersion} or newer.` };
  }
  return { ok: true };
}

/**
 * The gate for an exam's locked-down browser requirement.
 *  - Neither required: any browser.
 *  - Only one required: that one.
 *  - Both required: either one is accepted.
 */
export function verifyLockedBrowser(req: Request, exam: Exam | undefined): SebCheck {
  const ld = exam?.lockdown;
  const needSeb = !!ld?.requireSafeExamBrowser;
  const needOriole = !!ld?.requireOrioleBrowser;
  if (!needSeb && !needOriole) return { ok: true };

  const seb = needSeb ? verifySeb(req, exam) : null;
  if (seb?.ok) return seb;
  const oriole = needOriole ? checkOrioleBrowser(req, process.env.ORIOLE_BROWSER_KEY?.trim(), process.env.ORIOLE_BROWSER_MIN_VERSION?.trim() || undefined) : null;
  if (oriole?.ok) return oriole;

  if (needSeb && needOriole) return { ok: false, reason: "This exam must be opened in the Oriole Browser or in Safe Exam Browser." };
  return (seb ?? oriole)!;
}
