import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Loader2, CheckCircle2, Send, Check, Bell, Activity, Palette, KeyRound, Upload, Users, Trash2, X, Search, Plus, Download,
  ClipboardList, SlidersHorizontal,
} from "lucide-react";
import { AdminShell } from "@/components/AdminShell";
import { ErrorBanner } from "@/components/ui";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { useAuth } from "@/lib/auth";
import { parseBandEdges, bandRanges } from "@/lib/scoreBands";
import { clsx } from "clsx";
import { ContentSkeleton } from "@/components/Skeletons";

interface Settings {
  id: string;
  defaultPassingScore: number; defaultProctored: boolean; autoConfirmEnrollment: boolean;
  digestFrequency?: "off" | "daily" | "weekly";
  auditRetentionDays?: number;
  scoreBandEdges?: number[];
  smsReminders?: boolean;
  reliabilityAlertEmails?: string[];
  reliabilityAlertSmsNumbers?: string[];
  reliabilityNotifyOnDegraded?: boolean;
  mediaAssessmentEnabled?: boolean;
  brandColor?: string | null;
  ssoAutoProvision?: boolean;
  ssoAllowedDomains?: string[];
  ssoRosterEnabled?: boolean;
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const FALLBACK_BRAND = "#c6ff34";
const BRAND_PRESETS = ["#c6ff34", "#22d3ee", "#c084fc", "#fb923c", "#4ade80", "#f43f5e", "#60a5fa", "#f59e0b"];
const DEFAULT_EDGES = [20, 40, 60, 80];
const splitList = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean);

interface RosterEntry {
  email: string;
  studentId?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  gender?: string;
  studentClass?: string;
}
interface SmsStatus { mode: string; channel: string; live: boolean; from: string | null; }
type SaveStatus = "idle" | "saving" | "saved";

// How wide each tile is, by the width of the page's own area (container queries, not the screen):
// full width under 640px, half from 640px, and the 12-column bento from 1100px.
const SPAN = {
  exam: "col-span-12 @min-[1100px]:col-span-5",
  enroll: "col-span-12 @min-[640px]:col-span-6 @min-[1100px]:col-span-3",
  four: "col-span-12 @min-[640px]:col-span-6 @min-[1100px]:col-span-4",
  signin: "col-span-12 @min-[1100px]:col-span-4",
};

const rosterName = (e: RosterEntry) => [e.firstName, e.middleName, e.lastName].filter(Boolean).join(" ") || e.email.split("@")[0];

export function AdminSettings() {
  const t = useT();
  const { brandColor: effectiveBrandColor, refresh: refreshAuth } = useAuth();
  const [s, setS] = useState<Settings | null>(null);
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [digestBusy, setDigestBusy] = useState(false);
  const [digestMsg, setDigestMsg] = useState<string | null>(null);
  const [sms, setSms] = useState<SmsStatus | null>(null);
  const [smsTo, setSmsTo] = useState("");
  const [smsBusy, setSmsBusy] = useState(false);
  const [smsMsg, setSmsMsg] = useState<string | null>(null);
  const [alertEmailsText, setAlertEmailsText] = useState("");
  const [alertSmsText, setAlertSmsText] = useState("");
  const [scoreBandsText, setScoreBandsText] = useState("");
  const [scoreBandsErr, setScoreBandsErr] = useState(false);
  const [brandColorText, setBrandColorText] = useState("");
  const [ssoDomainsText, setSsoDomainsText] = useState("");
  const [ssoAvailable, setSsoAvailable] = useState(false);
  const [roster, setRoster] = useState<RosterEntry[]>([]);
  const [rosterUploading, setRosterUploading] = useState(false);
  const [rosterMsg, setRosterMsg] = useState<string | null>(null);
  const [newRosterEmail, setNewRosterEmail] = useState("");
  const [rosterSearch, setRosterSearch] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<Partial<Settings>>({}); // edits waiting for the next save
  const lastDigest = useRef<"daily" | "weekly">("weekly");

  useEffect(() => {
    api.get<{ settings: Settings }>("/admin/settings").then((d) => {
      setS(d.settings);
      setAlertEmailsText((d.settings.reliabilityAlertEmails ?? []).join(", "));
      setAlertSmsText((d.settings.reliabilityAlertSmsNumbers ?? []).join(", "));
      setScoreBandsText((d.settings.scoreBandEdges ?? DEFAULT_EDGES).join(", "));
      setBrandColorText(d.settings.brandColor ?? "");
      setSsoDomainsText((d.settings.ssoAllowedDomains ?? []).join(", "));
      if (d.settings.digestFrequency === "daily" || d.settings.digestFrequency === "weekly") lastDigest.current = d.settings.digestFrequency;
    }).catch((e) => setError(e.message));
  }, []);
  useEffect(() => { api.get<SmsStatus>("/admin/sms/status").then(setSms).catch(() => {}); }, []);
  useEffect(() => { api.get<{ microsoft: boolean }>("/auth/sso/config").then((d) => setSsoAvailable(d.microsoft)).catch(() => {}); }, []);
  const loadRoster = () => api.get<{ roster: RosterEntry[] }>("/admin/sso-roster").then((d) => setRoster(d.roster)).catch(() => {});
  useEffect(() => { void loadRoster(); }, []);

  // Autosave: every edit shows on screen at once and is saved half a second later. Edits made inside that
  // window are collected and sent together (a plain debounce would keep only the last one), and anything
  // still waiting when you leave the page is sent on the way out.
  const flush = async () => {
    const batch = pending.current;
    if (Object.keys(batch).length === 0) return;
    pending.current = {};
    try {
      await api.patch("/admin/settings", batch);
      setStatus("saved");
      if ("brandColor" in batch) await refreshAuth(); // re-theme the console straight away
    } catch (e) { setError((e as Error).message); setStatus("idle"); }
  };
  const update = (partial: Partial<Settings>) => {
    setS((cur) => (cur ? { ...cur, ...partial } : cur));
    Object.assign(pending.current, partial);
    setStatus("saving");
    setError(null);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 500);
  };
  useEffect(() => () => {
    clearTimeout(timer.current);
    const batch = pending.current;
    if (Object.keys(batch).length) { pending.current = {}; void api.patch("/admin/settings", batch).catch(() => {}); }
  }, []);

  const onBandsChange = (text: string) => {
    setScoreBandsText(text);
    const edges = parseBandEdges(text);
    if (!edges) { setScoreBandsErr(true); return; }
    setScoreBandsErr(false);
    update({ scoreBandEdges: edges });
  };

  const sendSmsTest = async () => {
    setSmsBusy(true); setSmsMsg(null);
    try { const r = await api.post<{ delivery: string; error: string | null }>("/admin/sms/test", { to: smsTo.trim() }); setSmsMsg(r.delivery === "sent" ? t("aset.smsSent") : r.delivery === "failed" ? t("aset.smsFailed", { error: r.error ?? t("aset.unknownError") }) : t("aset.smsLogged")); }
    catch (e) { setSmsMsg((e as Error).message); }
    finally { setSmsBusy(false); }
  };

  const sendDigestNow = async () => {
    setDigestBusy(true); setDigestMsg(null);
    try { const r = await api.post<{ sent: number }>("/admin/digest/send-now"); setDigestMsg(r.sent > 0 ? t("aset.digestSent", { n: r.sent }) : t("aset.digestNoActivity")); }
    catch (e) { setDigestMsg((e as Error).message); }
    finally { setDigestBusy(false); }
  };

  // ── Student roster (acts immediately, separate from the autosaved settings) ──
  const uploadRosterCsv = async (file: File) => {
    setRosterUploading(true); setRosterMsg(null);
    try {
      const csv = await file.text();
      const r = await api.post<{ count: number; errors?: string[] }>("/admin/sso-roster/upload", { csv });
      setRosterMsg(`Uploaded ${r.count} students${r.errors?.length ? ` (${r.errors.length} errors)` : ""}`);
      await loadRoster();
    } catch (e) { setRosterMsg((e as Error).message); }
    finally { setRosterUploading(false); if (fileInputRef.current) fileInputRef.current.value = ""; }
  };

  const addRosterEntry = async () => {
    const email = newRosterEmail.trim();
    if (!email) return;
    setRosterMsg(null);
    try {
      await api.post("/admin/sso-roster/add", { email });
      await loadRoster();
      setNewRosterEmail("");
    } catch (e) { setRosterMsg((e as Error).message); }
  };

  const removeRosterEntry = async (email: string) => {
    try {
      await api.del(`/admin/sso-roster/${encodeURIComponent(email)}`);
      setRoster((prev) => prev.filter((e) => e.email !== email));
    } catch (e) { setRosterMsg((e as Error).message); }
  };

  const clearRoster = async () => {
    if (!confirm("Remove all students from the roster?")) return;
    try {
      await api.del("/admin/sso-roster");
      setRoster([]);
      setRosterMsg("Roster cleared");
    } catch (e) { setRosterMsg((e as Error).message); }
  };

  const q = rosterSearch.trim().toLowerCase();
  const filteredRoster = q
    ? roster.filter((r) => r.email.includes(q) || rosterName(r).toLowerCase().includes(q) || r.studentId?.toLowerCase().includes(q))
    : roster;

  const statusNode = status === "saving"
    ? <span className="inline-flex items-center gap-1.5"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("aset.saving")}</span>
    : status === "saved"
    ? <span className="inline-flex items-center gap-1.5 text-emerald-400"><CheckCircle2 className="h-3.5 w-3.5" /> {t("aset.savedJustNow")}</span>
    : t("aset.autosaveNote");

  const usingDefaultColor = s?.brandColor == null;
  const swatchColor = HEX_RE.test(brandColorText) ? brandColorText : HEX_RE.test(effectiveBrandColor) ? effectiveBrandColor : FALLBACK_BRAND;
  const chooseColor = (c: string) => { setBrandColorText(c); update({ brandColor: c }); };
  const digestOn = (s?.digestFrequency ?? "off") !== "off";
  const smsHint = !sms ? t("aset.smsToggleHint")
    : sms.live
      ? <span className="text-emerald-400">{t("aset.providerLive", { detail: `${sms.channel}${sms.from ? ` · ${sms.from}` : ""}` })}</span>
      : <span className="text-amber-400">{t("aset.noProvider1")}<code>SMS_PROVIDER=twilio</code>{t("aset.noProvider2")}</span>;

  return (
    <AdminShell wide>
      <div className="fade-in @container w-full max-w-[1400px]">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--muted)]">{t("anav.secAdministration")}</p>
            <h1 className="mt-1 text-[22px] font-medium tracking-tight">{t("aset.title")}</h1>
          </div>
          {s && <span aria-live="polite" className="text-xs text-[var(--muted)]">{statusNode}</span>}
        </div>

        {error && <ErrorBanner className="mt-5">{error}</ErrorBanner>}
        {!s && !error && <ContentSkeleton variant="form" />}

        {s && (
          <div className="mt-5 grid grid-cols-12 gap-3">
            {/* 1. Exam defaults */}
            <Tile className={SPAN.exam} icon={<ClipboardList />} title={t("aset.examDefaults")}>
              <div>
                <div className="text-[13px] font-medium">{t("aset.defaultPassMark")}</div>
                <div className="text-[11.5px] text-[var(--muted)]">{t("aset.defaultPassHint")}</div>
                <div className="mt-2 flex items-baseline gap-1">
                  <input
                    type="number" min={0} max={100} inputMode="numeric" aria-label={t("aset.defaultPassMark")} value={s.defaultPassingScore}
                    onChange={(e) => update({ defaultPassingScore: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })}
                    style={{ width: `${String(s.defaultPassingScore).length + 1}ch` }}
                    className="rounded-md border border-transparent bg-transparent px-1 text-[40px] font-medium leading-none tabular-nums hover:border-[var(--border)] focus:border-[var(--border-strong)] focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                  <span className="text-xl text-[var(--muted)]">%</span>
                </div>
              </div>
              <Divider />
              <SubCard>
                <Row label={t("aset.proctorDefault")} hint={t("aset.proctorDefaultHint")} control={<Toggle on={s.defaultProctored} onChange={(v) => update({ defaultProctored: v })} label={t("aset.proctorDefault")} />} />
              </SubCard>
              <Divider />
              <div>
                <div className="text-[13px] font-medium">{t("aset.scoreBands")}</div>
                <div className="text-[11.5px] text-[var(--muted)]">{t("aset.scoreBandsHint")}</div>
                <input
                  className={clsx("input mt-2 h-[30px] w-full text-[13px]", scoreBandsErr && "border-rose-500")} value={scoreBandsText} placeholder="20, 40, 60, 80"
                  aria-label={t("aset.scoreBands")} onChange={(e) => onBandsChange(e.target.value)}
                />
                {scoreBandsErr
                  ? <span className="mt-1 block text-xs text-rose-400">{t("aset.scoreBandsErr")}</span>
                  : <BandBar edges={s.scoreBandEdges ?? DEFAULT_EDGES} />}
              </div>
            </Tile>

            {/* 2. Enrollment & data */}
            <Tile className={SPAN.enroll} icon={<SlidersHorizontal />} title={t("aset.tileEnrollData")}>
              <Row label={t("aset.autoConfirm")} hint={t("aset.autoConfirmHint")} control={<Toggle on={s.autoConfirmEnrollment} onChange={(v) => update({ autoConfirmEnrollment: v })} label={t("aset.autoConfirm")} />} />
              <Divider />
              <Row label={t("aset.mediaModuleToggle")} hint={t("aset.mediaModuleToggleHint")} control={<Toggle on={s.mediaAssessmentEnabled ?? false} onChange={(v) => update({ mediaAssessmentEnabled: v })} label={t("aset.mediaModuleToggle")} />} />
              <Divider />
              <Row
                label={t("aset.auditRetention")} hint={t("aset.auditRetentionHint")}
                control={(
                  <span className="flex items-center gap-1.5">
                    <input type="number" min={0} max={3650} aria-label={t("aset.auditRetention")} className="input h-[30px] w-16 text-[13px] tabular-nums" value={s.auditRetentionDays ?? 0}
                      onChange={(e) => update({ auditRetentionDays: Math.max(0, Math.min(3650, Number(e.target.value) || 0)) })} />
                    <span className="text-xs text-[var(--muted)]">{t("aset.days")}</span>
                  </span>
                )}
              />
            </Tile>

            {/* 3. Branding */}
            <Tile className={SPAN.four} icon={<Palette />} title="Branding">
              <div>
                <div className="text-[13px] font-medium">Primary colour</div>
                <div className="text-[11.5px] text-[var(--muted)]">Your own accent colour for this console, or the platform default.</div>
                <div className="mt-2 flex items-center gap-3">
                  <label title="Pick a colour" className="relative block h-16 w-16 shrink-0 cursor-pointer overflow-hidden rounded-lg border border-[var(--border-strong)]" style={{ background: swatchColor }}>
                    <input type="color" value={swatchColor} onChange={(e) => chooseColor(e.target.value)} aria-label="Primary colour" className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
                  </label>
                  <div className="min-w-0 flex-1">
                    <input
                      className={clsx("input h-[30px] w-full font-mono text-[13px] uppercase", brandColorText && !HEX_RE.test(brandColorText) && "border-rose-500")}
                      value={brandColorText} placeholder={effectiveBrandColor.toUpperCase()} maxLength={7} aria-label="Primary colour hex"
                      onChange={(e) => { setBrandColorText(e.target.value); if (HEX_RE.test(e.target.value)) update({ brandColor: e.target.value }); }}
                    />
                    <button
                      className="btn btn-ghost mt-1.5 !px-2 !py-1 text-xs disabled:opacity-40" disabled={usingDefaultColor}
                      onClick={() => { setBrandColorText(""); update({ brandColor: null }); }}
                    >
                      Use default
                    </button>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {BRAND_PRESETS.map((p) => (
                    <button
                      key={p} type="button" onClick={() => chooseColor(p)} title={p} aria-label={p}
                      className="h-5 w-5 rounded-full border-2 transition"
                      style={{ background: p, borderColor: s.brandColor && s.brandColor.toLowerCase() === p ? "var(--fg)" : "transparent" }}
                    />
                  ))}
                </div>
              </div>
            </Tile>

            {/* 4. Notifications */}
            <Tile className={SPAN.four} icon={<Bell />} title={t("aset.tileNotifications")}>
              <Row
                label={t("aset.emailDigests")} hint={t("aset.emailDigestsHint")}
                control={<Toggle on={digestOn} label={t("aset.emailDigests")} onChange={(v) => update({ digestFrequency: v ? lastDigest.current : "off" })} />}
              />
              {digestOn && (
                <Row
                  label={t("aset.digestFreq")} hint={t("aset.digestFreqHint")}
                  control={(
                    <Segmented
                      value={s.digestFrequency === "daily" ? "daily" : "weekly"}
                      options={[{ value: "daily", label: t("arep.daily") }, { value: "weekly", label: t("arep.weekly") }]}
                      onChange={(v) => { lastDigest.current = v as "daily" | "weekly"; update({ digestFrequency: v as "daily" | "weekly" }); }}
                    />
                  )}
                />
              )}
              <Row
                label={t("aset.sendDigestNow")} hint={digestMsg ?? undefined}
                control={(
                  <button onClick={sendDigestNow} disabled={digestBusy} className="btn btn-outline h-[30px] !px-3 text-xs disabled:opacity-50">
                    {digestBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : digestMsg ? <Check className="h-3.5 w-3.5" /> : <Send className="h-3.5 w-3.5" />} {t("aset.sendDigestNow")}
                  </button>
                )}
              />
              <Divider />
              <Row label={t("aset.smsToggle")} hint={smsHint} control={<Toggle on={s.smsReminders ?? false} onChange={(v) => update({ smsReminders: v })} label={t("aset.smsToggle")} />} />
              <div>
                <div className="text-[13px] font-medium">{t("aset.testNumber")}</div>
                <div className="mt-1.5 flex gap-2">
                  <input className="input h-[30px] min-w-0 flex-1 text-[13px]" value={smsTo} onChange={(e) => setSmsTo(e.target.value)} placeholder="+14155550123" aria-label={t("aset.testNumber")} />
                  <button onClick={sendSmsTest} disabled={smsBusy || !smsTo.trim()} className="btn btn-outline h-[30px] !px-3 text-xs disabled:opacity-50">
                    {smsBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} {t("aset.sendTest")}
                  </button>
                </div>
                {smsMsg && <p className="mt-1 text-[11.5px] text-[var(--muted)]">{smsMsg}</p>}
              </div>
            </Tile>

            {/* 5. Reliability alerts */}
            <Tile className={SPAN.four} icon={<Activity />} title={t("aset.reliabilityAlerts")}>
              <div>
                <div className="text-[13px] font-medium">{t("aset.alertEmails")}</div>
                <div className="text-[11.5px] text-[var(--muted)]">{t("aset.alertEmailsHint")}</div>
                <input className="input mt-1.5 h-[30px] w-full text-[13px]" value={alertEmailsText} placeholder="ops@example.com, oncall@example.com" aria-label={t("aset.alertEmails")}
                  onChange={(e) => { setAlertEmailsText(e.target.value); update({ reliabilityAlertEmails: splitList(e.target.value) }); }} />
              </div>
              <div>
                <div className="text-[13px] font-medium">{t("aset.alertSms")}</div>
                <div className="text-[11.5px] text-[var(--muted)]">{t("aset.alertSmsHint")}</div>
                <input className="input mt-1.5 h-[30px] w-full text-[13px]" value={alertSmsText} placeholder="+14155550123, +14155550124" aria-label={t("aset.alertSms")}
                  onChange={(e) => { setAlertSmsText(e.target.value); update({ reliabilityAlertSmsNumbers: splitList(e.target.value) }); }} />
              </div>
              <Divider />
              <SubCard>
                <Row label={t("aset.notifyOnDegraded")} hint={t("aset.notifyOnDegradedHint")} control={<Toggle on={s.reliabilityNotifyOnDegraded ?? false} onChange={(v) => update({ reliabilityNotifyOnDegraded: v })} label={t("aset.notifyOnDegraded")} />} />
              </SubCard>
            </Tile>

            {/* 6. Sign-in & access */}
            <Tile
              className={SPAN.signin} icon={<KeyRound />} title="Sign-in & access"
              tag={ssoAvailable
                ? <span className="rounded-full border border-brand-500/60 bg-brand-500/10 px-2 py-0.5 text-[10.5px] font-medium normal-case tracking-normal text-brand-400">SSO connected</span>
                : <span title="Set MS_CLIENT_ID, MS_TENANT and credentials in the server settings" className="rounded-full border border-amber-400/50 bg-amber-400/10 px-2 py-0.5 text-[10.5px] font-medium normal-case tracking-normal text-amber-400">SSO not configured</span>}
            >
              <Row label="Auto-provision new users" hint="Create a student account on their first Microsoft sign-in." control={<Toggle on={s.ssoAutoProvision ?? false} onChange={(v) => update({ ssoAutoProvision: v })} label="Auto-provision new users" />} />
              <Divider />
              <div>
                <div className="text-[13px] font-medium">Allowed email domains</div>
                <div className="text-[11.5px] text-[var(--muted)]">Only these domains are auto-provisioned (comma-separated). Empty allows any domain.</div>
                <input className="input mt-1.5 h-[30px] w-full text-[13px]" value={ssoDomainsText} placeholder="university.edu, school.org" aria-label="Allowed email domains"
                  onChange={(e) => { setSsoDomainsText(e.target.value); update({ ssoAllowedDomains: splitList(e.target.value).map((d) => d.toLowerCase()) }); }} />
              </div>
              <Divider />
              <Row label="Require student roster" hint="Only rostered students can sign in with Microsoft." control={<Toggle on={s.ssoRosterEnabled ?? false} onChange={(v) => update({ ssoRosterEnabled: v })} label="Require student roster" />} />
            </Tile>

            {/* 7. Student roster */}
            <Tile className="col-span-12" icon={<Users />} title="Student roster">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-[var(--card-2)] px-2.5 py-1 text-xs text-[var(--muted)]">{roster.length} students</span>
                <div className="relative min-w-[160px] flex-1 sm:max-w-[240px]">
                  <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
                  <input className="input h-[30px] w-full ps-8 text-[13px]" value={rosterSearch} onChange={(e) => setRosterSearch(e.target.value)} placeholder="Search name, email or ID" aria-label="Search students" />
                </div>
                <div className="flex min-w-[200px] flex-1 gap-2 sm:max-w-[360px]">
                  <input className="input h-[30px] min-w-0 flex-1 text-[13px]" value={newRosterEmail} onChange={(e) => setNewRosterEmail(e.target.value)} placeholder="Add one email…" aria-label="Add one email"
                    onKeyDown={(e) => e.key === "Enter" && addRosterEntry()} />
                  <button onClick={addRosterEntry} disabled={!newRosterEmail.trim()} className="btn btn-outline h-[30px] !px-3 text-xs disabled:opacity-50"><Plus className="h-3.5 w-3.5" /> Add</button>
                </div>
                <div className="ms-auto flex items-center gap-2">
                  <input ref={fileInputRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => e.target.files?.[0] && uploadRosterCsv(e.target.files[0])} />
                  <a
                    href="data:text/csv;charset=utf-8,StudentID,First Name,Middle Name,Last Name,Gender,Class,Email%0A12345,John,Michael,Doe,Male,Class A,john.doe@school.edu"
                    download="roster_template.csv" className="btn btn-ghost h-[30px] !px-2.5 text-xs" title="Download a CSV template"
                  >
                    <Download className="h-3.5 w-3.5" /> Template
                  </a>
                  <button onClick={() => fileInputRef.current?.click()} disabled={rosterUploading} className="btn btn-outline h-[30px] !border-brand-500 !px-3 text-xs !text-brand-400 disabled:opacity-50">
                    {rosterUploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} Upload CSV
                  </button>
                  <button onClick={clearRoster} disabled={roster.length === 0} title="Clear the whole roster" aria-label="Clear the whole roster" className="btn btn-ghost h-[30px] !px-2 text-[var(--muted)] hover:text-rose-400 disabled:opacity-40">
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <p className="text-[11.5px] text-[var(--muted)]">
                CSV columns: <code className="text-[10.5px]">StudentID, First Name, Middle Name, Last Name, Gender, Class, Email</code> (only Email is required). Uploading replaces the whole list.
              </p>
              {rosterMsg && <p className="text-xs text-amber-400">{rosterMsg}</p>}

              <div className="overflow-hidden rounded-lg border border-[var(--border)]">
                <div className="max-h-[200px] overflow-auto">
                  <table className="w-full text-[13px]">
                    <thead className="sticky top-0 bg-[var(--card-2)] text-xs text-[var(--muted)]">
                      <tr>
                        <th className="px-3 py-2 text-start font-medium">Name</th>
                        <th className="px-3 py-2 text-start font-medium">Email</th>
                        <th className="px-3 py-2 text-start font-medium">ID</th>
                        <th className="px-3 py-2 text-start font-medium">Class</th>
                        <th className="w-10 px-3 py-2"><span className="sr-only">Remove</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRoster.slice(0, 100).map((entry) => (
                        <tr key={entry.email} className="border-t border-[var(--border)]">
                          <td className="px-3 py-1.5">{rosterName(entry)}</td>
                          <td className="px-3 py-1.5 text-[var(--muted)]">{entry.email}</td>
                          <td className="px-3 py-1.5">{entry.studentId || <span className="text-[var(--muted)]">—</span>}</td>
                          <td className="px-3 py-1.5">
                            {entry.studentClass
                              ? <span className="rounded-full border border-brand-500/40 bg-brand-500/10 px-2 py-0.5 text-[11px] text-brand-400">{entry.studentClass}</span>
                              : <span className="text-[var(--muted)]">Unassigned</span>}
                          </td>
                          <td className="px-3 py-1.5 text-end">
                            <button onClick={() => removeRosterEntry(entry.email)} title="Remove from the roster" aria-label={`Remove ${entry.email}`} className="inline-grid h-6 w-6 place-items-center rounded-md text-[var(--muted)] hover:bg-[var(--card-2)] hover:text-rose-400">
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                      {filteredRoster.length === 0 && (
                        <tr><td colSpan={5} className="px-3 py-5 text-center text-[var(--muted)]">
                          {roster.length === 0 ? "No students yet. Upload a CSV or add one email." : `No students match "${rosterSearch.trim()}"`}
                        </td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
                {filteredRoster.length > 100 && (
                  <div className="border-t border-[var(--border)] px-3 py-2 text-center text-xs text-[var(--muted)]">Showing first 100 of {filteredRoster.length} students</div>
                )}
              </div>
            </Tile>
          </div>
        )}
      </div>
    </AdminShell>
  );
}

/** One bento tile: an uppercase title with a small accent icon, then its settings stacked below. */
function Tile({ icon, title, tag, children, className }: { icon: ReactNode; title: string; tag?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={clsx("card !shadow-none flex flex-col gap-3 px-[18px] py-4", className)}>
      <h2 className="flex items-center gap-2 text-xs font-medium uppercase tracking-[0.06em] text-[var(--muted)]">
        <span className="inline-flex h-[15px] w-[15px] items-center justify-center text-brand-400 [&>svg]:h-[15px] [&>svg]:w-[15px]">{icon}</span>
        {title}
        {tag && <span className="ms-auto">{tag}</span>}
      </h2>
      {children}
    </section>
  );
}

/** A setting: label and hint on the left, its control on the right. */
function Row({ label, hint, control }: { label: string; hint?: ReactNode; control: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-[13px] font-medium">{label}</div>
        {hint && <div className="text-[11.5px] leading-snug text-[var(--muted)]">{hint}</div>}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}

/** A thin line that fades out over the last 48px at each end. */
function Divider() {
  return <div aria-hidden className="h-px" style={{ background: "linear-gradient(to right, transparent, var(--border) 48px, var(--border) calc(100% - 48px), transparent)" }} />;
}

/** A recessed panel for a setting that deserves a little emphasis. */
function SubCard({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-[var(--border)] bg-[var(--card-2)] px-3 py-2.5">{children}</div>;
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className={clsx("inline-flex h-5 w-9 shrink-0 items-center rounded-full border px-[2px] transition-colors", on ? "border-brand-500 bg-brand-500/20" : "border-[var(--border-strong)] bg-[var(--card-2)]")}
    >
      <span className={clsx("h-3.5 w-3.5 rounded-full transition-transform duration-150", on ? "translate-x-4 bg-brand-400 rtl:-translate-x-4" : "bg-[var(--muted)]")} />
    </button>
  );
}

function Segmented({ value, options, onChange }: { value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
  return (
    <div role="group" className="inline-flex rounded-md border border-[var(--border-strong)] p-0.5">
      {options.map((o) => (
        <button
          key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}
          className={clsx("rounded px-2.5 py-1 text-xs font-medium transition-colors", value === o.value ? "bg-brand-500/20 text-brand-400" : "text-[var(--muted)] hover:text-[var(--fg)]")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** One segment per score band, as wide as its range, getting brighter towards the top band. */
function BandBar({ edges }: { edges: number[] }) {
  const bands = bandRanges(edges);
  return (
    <div className="mt-2.5" role="img" aria-label={bands.map((b) => `${b.lo} to ${b.hi}`).join(", ")}>
      <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full">
        {bands.map((b, i) => (
          <span
            key={b.lo} title={`${b.lo}–${b.hi}%`}
            style={{ flex: b.hi - b.lo + 1, background: `color-mix(in oklch, var(--color-brand-500) ${25 + (75 * i) / Math.max(1, bands.length - 1)}%, var(--card-2))` }}
          />
        ))}
      </div>
      <div className="mt-1 flex text-[10px] tabular-nums text-[var(--muted)]">
        {bands.map((b) => <span key={b.lo} style={{ flex: b.hi - b.lo + 1 }}>{b.lo}</span>)}
      </div>
    </div>
  );
}
