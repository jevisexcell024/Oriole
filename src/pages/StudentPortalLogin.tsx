import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2, ArrowRight, Eye, EyeOff, MailCheck } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { api } from "@/lib/api";
import { landingFor } from "@/lib/roles";
import { useT } from "@/lib/i18n";
import {
  AuthGlassLayout, authField as field, authDarkButton as darkButton, authOutlineButton, authTextButton, authErrorBox, authHeading, authSubtext,
} from "@/components/AuthGlassLayout";

// Why a Microsoft sign-in bounced back to /portal (?sso_error=<code> from the server).
const SSO_ERRORS: Record<string, string> = {
  no_account: "We couldn't find a student account for that Microsoft account. Ask your administrator to add your school email.",
  no_school: "Microsoft sign-in can't tell which school to add you to. Please contact your administrator.",
  not_in_roster:"Your email is not on the approved student list. Please contact your administrator to be added.",
  domain_blocked: "Your email domain is not allowed. Please use your school email address.",
  staff: "That account belongs to staff. Staff sign in from the staff sign-in page.",
  blocked: "Your school's access is currently unavailable. Contact your administrator.",
  limit: "Your school has reached its student limit, so a new account couldn't be created. Contact your administrator.",
  cancelled: "Microsoft sign-in was cancelled.",
  expired: "That sign-in took too long or was interrupted. Please try again.",
  unavailable: "Microsoft sign-in isn't available right now.",
  failed: "Microsoft sign-in didn't work. Please try again, or use your password.",
};

function MicrosoftMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 21 21" aria-hidden="true">
      <rect x="1" y="1" width="9" height="9" fill="#F25022" /><rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
      <rect x="1" y="11" width="9" height="9" fill="#00A4EF" /><rect x="11" y="11" width="9" height="9" fill="#FFB900" />
    </svg>
  );
}

/** Student portal sign-in — its own URL (/portal) and its own page, separate
 *  from the staff sign-in at /login. The server only accepts candidate accounts
 *  here (and only staff on /login), so the two audiences never share a door.
 *  The window around it is shared with the staff page (AuthGlassLayout), so the two look the same. */
export function StudentPortalLogin() {
  const { user, login, verify2fa } = useAuth();
  const t = useT();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // "forgot" = the reset step is showing; "sent" = the request has gone out.
  const [forgot, setForgot] = useState(false);
  const [sent, setSent] = useState(false);
  const [twoFA, setTwoFA] = useState(false);
  const [code, setCode] = useState("");
  const [msSso, setMsSso] = useState(false);

  // Is Microsoft sign-in switched on? And did we just come back from a failed attempt?
  useEffect(() => {
    // Local development only: open /portal?ms=1 to preview the Microsoft button without configuring Microsoft sign-in.
    // Only works when the page is served from localhost.
    const preview = window.location.hostname === "localhost" && new URLSearchParams(window.location.search).get("ms") === "1";
    if (preview) setMsSso(true);
    api.get<{ microsoft: boolean }>("/auth/sso/config").then((d) => setMsSso(d.microsoft || preview)).catch(() => {});
    const code = new URLSearchParams(window.location.search).get("sso_error");
    if (code) {
      setError(SSO_ERRORS[code] ?? SSO_ERRORS.failed);
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  // Already signed in (any role) — just send them to their own landing page.
  useEffect(() => {
    if (!user) return;
    navigate(user.mustChangePassword ? "/force-password-change" : landingFor(user.role), { replace: true });
  }, [user, navigate]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await login(email.trim(), password, undefined, "student");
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

  const sendReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.post("/auth/forgot-password", { email: email.trim() });
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const smallHeading = "text-[34px] font-bold leading-[1.05] tracking-tight xl:text-[42px]";

  return (
    <AuthGlassLayout audience="student" headline="Where your exams come together">
      {forgot ? (
        sent ? (
          <>
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-black/30 bg-white/60"><MailCheck className="h-6 w-6" /></span>
            <h1 className={`mt-5 ${smallHeading}`}>Check your email</h1>
            <p className="mt-4 text-[15px] font-medium leading-relaxed text-black/85">If there is a student account for <span className="font-bold text-black">{email.trim()}</span>, we have sent a link to choose a new password. It works once and expires in 1 hour.</p>
            <button type="button" onClick={() => { setForgot(false); setSent(false); setError(null); }} className={`${darkButton} mt-7`}>
              Back to sign in <ArrowRight className="h-5 w-5" />
            </button>
          </>
        ) : (
          <>
            <p className="mb-2 text-xs font-bold uppercase tracking-[0.16em] text-black/70">Student portal</p>
            <h1 className={smallHeading}>Reset your password</h1>
            <p className="mt-4 text-[15px] font-medium leading-relaxed text-black/85">Enter the email for your student account and we will send you a link to choose a new password.</p>
            <form onSubmit={sendReset} className="mt-5 space-y-4 xl:mt-7">
              <input className={field} aria-label={t("auth.email")} type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                placeholder={t("auth.email")} autoComplete="username" autoFocus required />
              {error && <div role="alert" className={authErrorBox}>{error}</div>}
              <button type="submit" disabled={busy || !email.trim()} className={darkButton}>
                {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> Sending…</> : <>Send reset link <ArrowRight className="h-5 w-5" /></>}
              </button>
              <p className="text-sm">
                <button type="button" onClick={() => { setForgot(false); setError(null); }} className={authTextButton}>{t("auth.backToSignIn")}</button>
              </p>
            </form>
          </>
        )
      ) : twoFA ? (
        <>
          <h1 className={smallHeading}>{t("auth.2faTitle")}</h1>
          <p className="mt-4 text-[15px] font-medium leading-relaxed text-black/85">{t("auth.2faSubtitle")}</p>
          <form onSubmit={verifyCode} className="mt-5 space-y-4 xl:mt-7">
            <input className={`${field} text-center text-lg tracking-[0.4em]`} aria-label={t("auth.authCode")} value={code} onChange={(e) => setCode(e.target.value)}
              placeholder="123456" inputMode="numeric" autoComplete="one-time-code" autoFocus />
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
          <p className="mb-2 text-xs font-bold uppercase tracking-[0.16em] text-black/70">Student portal</p>
          <h1 className={authHeading}>{t("auth.welcome")}</h1>
          <p className={authSubtext}>Sign in to see your exams, results and certificates.</p>

          <form onSubmit={submit} className="mt-5 space-y-4 xl:mt-7">
            <div className="space-y-3">
              <input className={field} aria-label={t("auth.email")} value={email} onChange={(e) => setEmail(e.target.value)}
                placeholder={t("auth.email")} autoComplete="username" autoFocus />
              <div className="relative">
                <input className={`${field} pr-12`} aria-label={t("auth.password")} type={showPw ? "text" : "password"} value={password}
                  onChange={(e) => setPassword(e.target.value)} placeholder={t("auth.password")} autoComplete="current-password" />
                <button type="button" onClick={() => setShowPw((v) => !v)} aria-label={showPw ? "Hide password" : "Show password"}
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-black/70 transition hover:text-black">
                  {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-4">
              {error && <div role="alert" className={authErrorBox}>{error}</div>}
              <button type="submit" disabled={busy} className={darkButton}>
                {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> {t("auth.signingIn")}</> : <>{t("auth.signIn")} <ArrowRight className="h-5 w-5" /></>}
              </button>
              <p className="text-sm">
                <button type="button" onClick={() => { setForgot(true); setError(null); }} className={authTextButton}>{t("auth.forgot")}</button>
              </p>
            </div>
          </form>

          {msSso && (
            <>
              <div className="my-3.5 flex items-center gap-3 text-xs font-medium text-black/70"><span className="h-px flex-1 bg-black/25" /> or <span className="h-px flex-1 bg-black/25" /></div>
              <a href="/api/auth/sso/microsoft/start" className={authOutlineButton}>
                <MicrosoftMark /> Continue with Microsoft
              </a>
            </>
          )}
        </>
      )}
    </AuthGlassLayout>
  );
}
