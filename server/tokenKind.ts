/**
 * Some tokens are made for one narrow purpose: the short "enter your 2FA code now" token handed out after the password step, the
 * password setup / reset links sent by e-mail, and the "delivery" token that lets a device hand in the saved answers of ONE exam
 * attempt. They are signed with the same secret as sessions, so they pass a signature
 * check. They must never be accepted as a signed-in session — the 2FA token in particular would otherwise let someone who knows
 * only the password skip the 2FA code by copying that token into the session cookie.
 */
export function isPurposeToken(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const p = payload as Record<string, unknown>;
  return p.p2fa === true || p.pwSetup === true || p.pwReset === true || p.deliver === true;
}
