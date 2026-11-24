import { useEffect, useId, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2, ArrowRight, Eye, EyeOff, GraduationCap, BadgeCheck, Activity, FileText } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { landingFor } from "@/lib/roles";
import { BrandMark } from "@/components/BrandMark";
import { useT } from "@/lib/i18n";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";

// The staff sign-in page: a bright "window" floating on a white page that has soft lime light and fine rings behind it. On the left,
// glossy lime-and-black shapes under a frosted pane, with the sign-in itself on a thick frosted-glass card; on the right, the headline
// and the way in for students. Dark rounded buttons, thin outlined fields, no drop shadows.
// (Class names are written out in full on purpose: the stylesheet only contains classes that appear whole in the source.)

const field =
  "h-12 w-full rounded-xl border border-black/35 bg-white/55 px-4 text-sm text-[#111110] placeholder:text-black/50 outline-none transition focus:border-black focus:bg-white focus:ring-4 focus:ring-black/10";
const darkButton =
  "flex h-14 w-full items-center justify-between gap-2 rounded-2xl bg-gradient-to-r from-[#0c0c0e] to-[#2b2b30] px-6 text-[15px] font-bold text-white transition hover:brightness-125 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black disabled:opacity-70";
const pill =
  "inline-flex h-9 items-center gap-1.5 rounded-full border border-black/20 bg-white/70 px-4 text-xs font-semibold text-[#111110] backdrop-blur transition hover:bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111110]";
const languagePill = "[&_select]:h-9 [&_select]:rounded-full [&_select]:border-black/20 [&_select]:bg-white/70 [&_select]:pr-4";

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
    <div className="force-light relative flex min-h-screen items-center justify-center overflow-hidden bg-[#f7f8f2] p-3 sm:p-5 lg:p-8">
      <PageBackdrop />
      <div
        className="relative z-10 grid min-h-[calc(100vh-1.5rem)] w-full max-w-[1100px] overflow-hidden rounded-[28px] border border-black/10 sm:min-h-[calc(100vh-2.5rem)] lg:h-[min(760px,calc(100vh-4rem))] lg:min-h-[620px] lg:grid-cols-[6fr_5fr]"
        style={{ background: "linear-gradient(135deg, #ffffff 0%, #f6f7ef 100%)", color: "#111110" }}
      >
        {/* ── Left: the frosted picture, with the sign-in on a thick frosted-glass card ── */}
        <section className="relative flex flex-col justify-center p-4 sm:p-8 lg:p-0">
          <FrostedShapes />
          <div className="relative z-10 flex flex-col overflow-hidden rounded-[34px] border border-white/80 bg-white/40 backdrop-blur-3xl backdrop-saturate-150 lg:absolute lg:inset-x-[8%] lg:inset-y-[8%]">
            {/* the milky sheen of frosted glass, brightest at the top left, and its fine grain */}
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-white/60 via-white/10 to-transparent" aria-hidden="true" />
            <div className="pointer-events-none absolute inset-0 opacity-40 mix-blend-overlay" style={{ backgroundImage: FROST_GRAIN }} aria-hidden="true" />

            <div className="relative flex flex-1 flex-col p-6 sm:p-8 xl:p-10">
              <header className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <BrandMark className="h-9 w-9 rounded-lg object-contain" />
                  <span className="text-[17px] font-extrabold tracking-tight">Oriole</span>
                </div>
                {/* on narrow screens the right-hand side is not shown, so its two small controls live here */}
                <div className="flex flex-wrap items-center gap-2 lg:hidden">
                  <a href="/request-access" className={pill}>Request access</a>
                  <LanguageSwitcher themed className={languagePill} />
                </div>
              </header>

              <div className="flex flex-1 flex-col justify-center py-6 xl:py-8">
                <div className="w-full max-w-md">
                  {twoFA ? (
                    <>
                      <h1 className="text-[34px] font-bold leading-[1.05] tracking-tight xl:text-[42px]">{t("auth.2faTitle")}</h1>
                      <p className="mt-4 text-[15px] leading-relaxed text-black/70">{t("auth.2faSubtitle")}</p>
                      <form onSubmit={verifyCode} className="mt-5 space-y-4 xl:mt-7">
                        <input
                          className={`${field} text-center text-lg tracking-[0.4em]`}
                          aria-label={t("auth.authCode")}
                          value={code} onChange={(e) => setCode(e.target.value)}
                          placeholder="123456" inputMode="numeric" autoComplete="one-time-code" autoFocus
                        />
                        {error && <div role="alert" className="rounded-xl border border-rose-700/60 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800">{error}</div>}
                        <button type="submit" disabled={busy} className={darkButton}>
                          {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> {t("auth.verifying")}</> : <>{t("auth.verify")} <ArrowRight className="h-5 w-5" /></>}
                        </button>
                        <p className="text-sm">
                          <button type="button" onClick={() => { setTwoFA(false); setCode(""); setError(null); }} className="font-semibold underline underline-offset-4 hover:text-black/70">{t("auth.backToSignIn")}</button>
                        </p>
                      </form>
                    </>
                  ) : (
                    <>
                      <h1 className="text-[36px] font-bold leading-[1.05] tracking-tight xl:text-[48px]">{t("auth.welcome")}</h1>
                      <p className="mt-3 text-[15px] leading-relaxed text-black/70 xl:mt-4">{t("auth.subtitle")}</p>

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
                              className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-black/55 transition hover:text-black"
                            >
                              {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                            </button>
                          </div>
                        </div>

                        <div className="space-y-4">
                          {error && <div role="alert" className="rounded-xl border border-rose-700/60 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800">{error}</div>}
                          {forgot && <div className="rounded-xl border border-black/20 bg-white/60 px-4 py-2.5 text-xs text-black/70">Contact your administrator to reset your password.</div>}
                          <button type="submit" disabled={busy} className={darkButton}>
                            {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> {t("auth.signingIn")}</> : <>{t("auth.signIn")} <ArrowRight className="h-5 w-5" /></>}
                          </button>
                          <p className="text-sm">
                            <button type="button" onClick={() => setForgot(true)} className="font-semibold underline underline-offset-4 hover:text-black/70">{t("auth.forgot")}</button>
                          </p>
                        </div>
                      </form>
                    </>
                  )}
                </div>
              </div>

              <footer className="flex items-center gap-1.5 text-[11px] text-black/60">
                <BrandMark className="h-3.5 w-3.5 rounded-[3px]" /> Secured by <span className="font-semibold text-black">JevisLab</span> · Oriole
              </footer>
            </div>
          </div>
          <Rail />
        </section>

        {/* ── Right (wide screens): the headline and the way in for students ── */}
        <section className="relative hidden flex-col px-12 py-8 lg:flex">
          <header className="flex flex-wrap items-center justify-end gap-2">
            <a href="/request-access" className={pill}>Request access</a>
            <LanguageSwitcher themed className={languagePill} />
          </header>
          <div className="flex flex-1 flex-col justify-center pl-6">
            <h2 className="max-w-sm text-[40px] font-bold leading-[1.08] tracking-tight xl:text-[46px]">{t("auth.heroHeadline")}</h2>
          </div>
        </section>
      </div>
    </div>
  );
}

/** Fine white grain, as a tiny drawn picture, laid over the frosted surfaces so they read as frosted rather than just blurred. */
const FROST_GRAIN =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 0.7 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")";

/** The picture with a frosted pane laid over all of it (the glass card on top is frosted more thickly, so it still stands out). */
function FrostedShapes() {
  return (
    <>
      <Shapes />
      <div className="pointer-events-none absolute inset-0 bg-white/20 backdrop-blur-lg backdrop-saturate-150" aria-hidden="true" />
      <div className="pointer-events-none absolute inset-0 opacity-30 mix-blend-overlay" style={{ backgroundImage: FROST_GRAIN }} aria-hidden="true" />
    </>
  );
}

/** The slim rounded strip of round buttons on the seam between the two sides (wide screens only). */
function Rail() {
  const items = [
    { href: "/portal", label: "Student portal", Icon: GraduationCap },
    { href: "/verify", label: "Verify a certificate", Icon: BadgeCheck },
    { href: "/status", label: "System status", Icon: Activity },
    { href: "/request-access", label: "Request access", Icon: FileText },
  ];
  return (
    <nav
      aria-label="Quick links"
      className="absolute right-0 top-1/2 z-20 hidden -translate-y-1/2 translate-x-1/2 flex-col gap-3 rounded-[28px] border border-black/10 bg-[#f3f3f4] p-2.5 lg:flex"
    >
      {items.map(({ href, label, Icon }) => (
        <a
          key={href}
          href={href}
          title={label}
          aria-label={label}
          className="flex h-12 w-12 items-center justify-center rounded-full bg-[#e3e3e5] text-[#111110] transition hover:bg-[#111110] hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
        >
          <Icon className="h-5 w-5" />
        </a>
      ))}
    </nav>
  );
}

/**
 * Behind the whole window: soft lime light, a fine grid that fades toward the edges, and thin lime rings around two corners. All drawn
 * with the page itself (no picture, no video), so it costs nothing to load and is sharp on any screen.
 */
function PageBackdrop() {
  return (
    <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden" aria-hidden="true">
      <div className="absolute -left-40 -top-40 h-[560px] w-[560px] rounded-full bg-[#c6ff34]/45 blur-[110px]" />
      <div className="absolute -bottom-52 -right-32 h-[640px] w-[640px] rounded-full bg-[#d4ff5c]/55 blur-[120px]" />
      <div className="absolute -bottom-44 left-[28%] h-[360px] w-[360px] rounded-full bg-[#e6ff9a]/60 blur-[100px]" />
      <div className="absolute inset-0 [-webkit-mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_72%)] [background-image:linear-gradient(rgba(17,17,16,0.05)_1px,transparent_1px),linear-gradient(90deg,rgba(17,17,16,0.05)_1px,transparent_1px)] [background-size:56px_56px] [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_72%)]" />
      <svg className="absolute -left-52 -top-52 h-[640px] w-[640px]" viewBox="0 0 640 640">
        <g fill="none" stroke="#7fbf00" strokeOpacity="0.35" strokeWidth="1.2">
          <circle cx="320" cy="320" r="130" /><circle cx="320" cy="320" r="195" /><circle cx="320" cy="320" r="260" /><circle cx="320" cy="320" r="310" strokeDasharray="2 9" strokeLinecap="round" />
        </g>
        <circle cx="450" cy="320" r="7" fill="#c6ff34" stroke="#7fbf00" strokeOpacity="0.5" />
        <circle cx="320" cy="125" r="5" fill="#c6ff34" stroke="#7fbf00" strokeOpacity="0.5" />
      </svg>
      <svg className="absolute -bottom-60 -right-60 h-[720px] w-[720px]" viewBox="0 0 720 720">
        <g fill="none" stroke="#7fbf00" strokeOpacity="0.35" strokeWidth="1.2">
          <circle cx="360" cy="360" r="140" /><circle cx="360" cy="360" r="215" /><circle cx="360" cy="360" r="290" /><circle cx="360" cy="360" r="345" strokeDasharray="2 9" strokeLinecap="round" />
        </g>
        <circle cx="215" cy="260" r="8" fill="#c6ff34" stroke="#7fbf00" strokeOpacity="0.5" />
        <circle cx="500" cy="300" r="5" fill="#c6ff34" stroke="#7fbf00" strokeOpacity="0.5" />
        <circle cx="330" cy="505" r="6" fill="#c6ff34" stroke="#7fbf00" strokeOpacity="0.5" />
      </svg>
    </div>
  );
}

/**
 * Soft glossy shapes in the brand colours — lime, and black with a sheen — over a pale wash. Drawn, not a picture or a video, so it costs
 * nothing to load and is sharp on any screen. `useId` keeps the gradient names apart when the shapes appear twice on one page.
 */
function Shapes() {
  const uid = useId().replace(/:/g, "");
  const g = (name: string) => `${name}-${uid}`;
  return (
    <svg className="absolute inset-0 h-full w-full" viewBox="0 0 600 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id={g("wash")} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f6f9ee" /><stop offset="1" stopColor="#dfe9bf" />
        </linearGradient>
        <linearGradient id={g("lime")} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#efffab" /><stop offset="0.45" stopColor="#c6ff34" /><stop offset="1" stopColor="#6fae00" />
        </linearGradient>
        <linearGradient id={g("ink")} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#55555b" /><stop offset="0.4" stopColor="#1a1a1d" /><stop offset="1" stopColor="#000" />
        </linearGradient>
        <radialGradient id={g("glow")} cx="0.45" cy="0.4" r="0.6">
          <stop offset="0" stopColor="#fff" stopOpacity="0.85" /><stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <filter id={g("soft")}><feGaussianBlur stdDeviation="3" /></filter>
      </defs>
      <rect width="600" height="800" fill={`url(#${g("wash")})`} />
      <rect width="600" height="800" fill={`url(#${g("glow")})`} />
      {/* the big lime ribbon from the top */}
      <path d="M230 -30 C 340 30, 470 6, 560 -30 L 640 -30 L 640 430 C 560 340, 470 392, 436 306 C 402 220, 296 196, 244 106 C 220 64, 206 14, 230 -30 Z" fill={`url(#${g("lime")})`} />
      <path d="M262 -10 C 300 56, 392 104, 430 190" fill="none" stroke="#fff" strokeOpacity="0.6" strokeWidth="9" strokeLinecap="round" filter={`url(#${g("soft")})`} />
      {/* the black glossy shape from the lower left */}
      <path d="M-40 486 C 60 424, 176 452, 236 536 C 296 620, 258 706, 156 744 C 96 766, 20 780, -40 800 Z" fill={`url(#${g("ink")})`} />
      <path d="M-10 478 C 70 440, 160 462, 214 520" fill="none" stroke="#fff" strokeOpacity="0.4" strokeWidth="7" strokeLinecap="round" filter={`url(#${g("soft")})`} />
      {/* a smaller lime shape at the bottom */}
      <path d="M338 636 C 424 572, 528 606, 566 688 C 604 770, 524 830, 424 806 C 332 784, 276 700, 338 636 Z" fill={`url(#${g("lime")})`} opacity="0.92" />
      <path d="M368 640 C 410 610, 470 616, 506 650" fill="none" stroke="#fff" strokeOpacity="0.55" strokeWidth="6" strokeLinecap="round" filter={`url(#${g("soft")})`} />
    </svg>
  );
}
