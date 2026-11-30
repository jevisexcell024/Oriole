import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2, ArrowRight, Eye, EyeOff } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { landingFor } from "@/lib/roles";
import { useT } from "@/lib/i18n";
import {
  AuthGlassLayout, authField as field, authDarkButton as darkButton, authTextButton, authErrorBox, authNoteBox, authHeading, authSubtext,
} from "@/components/AuthGlassLayout";

// The staff sign-in page. The window around it (frosted page, glass card, clear glass on the right) is shared with the student sign-in at
// /portal (see AuthGlassLayout), so the two always look the same; this file holds only the staff words and steps.

export function Login() {
  const { user, login, verify2fa } = useAuth();
  const t = useT();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [forgot, setForgot] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [twoFA, setTwoFA] = useState(false);
  const [code, setCode] = useState("");

  // Staff (admin/facilitator/proctor) land on the admin dashboard; students on theirs —
  // unless a first-time password setup is still outstanding, which takes priority
  // over everything else (and avoids a flash of the real dashboard before Protected
  // would otherwise bounce them there).
  useEffect(() => {
    if (!user) return;
    navigate(user.mustChangePassword ? "/force-password-change" : landingFor(user.role), { replace: true });
  }, [user, navigate]);

  // Surface any SSO callback error (the Microsoft sign-in button has been removed,
  // but a direct callback hit can still redirect back here with ?sso=…).
  useEffect(() => {
    const sso = new URLSearchParams(window.location.search).get("sso");
    if (sso === "nouser") setError(t("auth.ssoNoUser"));
    else if (sso === "error") setError(t("auth.ssoError"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await login(email.trim(), password);
      if (r.twoFactorRequired) setTwoFA(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign in failed.");
    } finally {
      setBusy(false);
    }
  };

  const verifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await verify2fa(code.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid code.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthGlassLayout audience="staff">
      {twoFA ? (
        <>
          <h1 className="text-[34px] font-bold leading-[1.05] tracking-tight xl:text-[42px]">{t("auth.2faTitle")}</h1>
          <p className="mt-4 text-[15px] font-medium leading-relaxed text-black/85">{t("auth.2faSubtitle")}</p>
          <form onSubmit={verifyCode} className="mt-5 space-y-4 xl:mt-7">
            <input
              className={`${field} text-center text-lg tracking-[0.4em]`}
              aria-label={t("auth.authCode")}
              value={code} onChange={(e) => setCode(e.target.value)}
              placeholder="123456" inputMode="numeric" autoComplete="one-time-code" autoFocus
            />
            {error && <div role="alert" className={authErrorBox}>{error}</div>}
            <button type="submit" disabled={busy} className={darkButton}>
              {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> {t("auth.verifying")}</> : <>{t("auth.verify")} <ArrowRight className="h-5 w-5" /></>}
            </button>
            <p className="text-sm">
              <button type="button" onClick={() => { setTwoFA(false); setCode(""); setError(null); }} className={authTextButton}>{t("auth.backToSignIn")}</button>
            </p>
          </form>
        </>
      ) : (
        <>
          <h1 className={authHeading}>{t("auth.welcome")}</h1>
          <p className={authSubtext}>{t("auth.subtitle")}</p>

          <form onSubmit={submit} className="mt-5 space-y-4 xl:mt-7">
            <div className="space-y-3">
              <input
                className={field}
                aria-label={t("auth.email")}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t("auth.email")}
                autoComplete="username"
              />
              <div className="relative">
                <input
                  className={`${field} pr-12`}
                  aria-label={t("auth.password")}
                  type={showPw ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t("auth.password")}
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  onClick={() => setShowPw((v) => !v)}
                  aria-label={showPw ? "Hide password" : "Show password"}
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-black/70 transition hover:text-black"
                >
                  {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-4">
              {error && <div role="alert" className={authErrorBox}>{error}</div>}
              {forgot && <div className={authNoteBox}>Contact your administrator to reset your password.</div>}
              <button type="submit" disabled={busy} className={darkButton}>
                {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> {t("auth.signingIn")}</> : <>{t("auth.signIn")} <ArrowRight className="h-5 w-5" /></>}
              </button>
              <p className="text-sm">
                <button type="button" onClick={() => setForgot(true)} className={authTextButton}>{t("auth.forgot")}</button>
              </p>
            </div>
          </form>
        </>
      )}
    </AuthGlassLayout>
  );
}
