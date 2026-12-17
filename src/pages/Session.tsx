import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Clock, ShieldCheck, AlertTriangle, Loader2, Send, ChevronLeft, ChevronRight, CircleDot, Circle,
  Lock, Maximize, EyeOff, Flag, Check, CloudOff, CloudUpload, X, CheckSquare, Square,
  ChevronUp, ChevronDown, Upload, Pause as PauseIcon, MessageSquare, WifiOff, MapPin, Coffee, Volume2, VolumeX,
} from "lucide-react";
import { api, sendBeaconJson, isNetworkFailure } from "@/lib/api";
import { rememberExam, recallExam, prefetchExamMedia, noteExamTick, type ExamLoad } from "@/lib/examPackage";
import { markFinished, getAllAnswers } from "@/lib/offlineStorage";
import { requestPersistentStorage, requestBackgroundDelivery } from "@/lib/backgroundDelivery";
import { useProctoring } from "@/lib/proctoring";
import { useGeofenceMonitor } from "@/lib/geofence";
import { useExamLockdown, type LockdownEvent } from "@/lib/lockdown";
import { useWakeLock } from "@/lib/wakeLock";
import { useAnswerSync } from "@/lib/useAnswerSync";
import { useReadAloud, speechTextFor } from "@/lib/readAloud";
import { useBreakMusic } from "@/lib/breakMusic";
import { useBandwidthManager } from "@/lib/bandwidthManager";
import { getSnapshotConfig, captureAdaptiveSnapshot, getBandwidthModeLabel } from "@/lib/adaptiveSnapshot";
import { useBatchedUploader, type ControlState } from "@/lib/batchedUploader";
import { useOfflineSync, useSustained } from "@/lib/useOfflineSync";
import { answerStamp } from "@/lib/answerStamp";
import { CodeAnswer } from "@/components/CodeAnswer";
import { Calculator } from "@/components/Calculator";
import { MediaStimulus } from "@/components/MediaStimulus";
import { ConnectionIndicator } from "@/components/ConnectionIndicator";
import { OfflineIndicator, OfflineBanner } from "@/components/OfflineIndicator";
import { INITIAL_CALC_STATE, type CalcState } from "@shared/calculator";
import { detectIncognito } from "@/lib/incognito";
import { MathText } from "@/lib/richtext";
import { useT } from "@/lib/i18n";
import type { Attempt, Exam, PublicQuestion } from "@shared/types";
import { clsx } from "clsx";
import { ContentSkeleton } from "@/components/Skeletons";

/** Parse a JSON-array answer value, padded to `len` slots. */
function arrAnswer(value: string, len: number): string[] {
  let a: string[] = [];
  try { const p = JSON.parse(value || "[]"); if (Array.isArray(p)) a = p.map((x) => (x == null ? "" : String(x))); } catch { /* ignore */ }
  return Array.from({ length: len }, (_, i) => a[i] ?? "");
}

/** What the server sends when the exam opens (see examPackage.ts — the same shape is what gets saved on the computer), plus the
 *  server's own count of confirmed violations so far (so a reload starts from the true number). */
type LoadResp = ExamLoad & { flagCount?: number; integrity?: number };

/** Text-size steps offered on the exam page, and where the choice is remembered. */
const TEXT_SCALES = [1, 1.15, 1.3, 1.5] as const;
const TEXT_SCALE_KEY = "orcalis-exam-text-scale";
/** How long a warning banner ("Integrity violation recorded…") stays on screen before it fades. */
const BANNER_MS = 10_000;

export function Session() {
  const t = useT();
  const { attemptId } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<LoadResp | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [idx, setIdx] = useState(0);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // True while the exam is being ended FOR the student (a violation, the time running out, the school closing it): the screen is then
  // covered with a "Submitting your exam" message instead of looking frozen.
  const [autoSubmitting, setAutoSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittedRef = useRef(false);
  const proctored = data?.exam.proctored ?? false;
  const ld = data?.exam.lockdown;
  const violationLimit = ld?.violationLimit ?? 0;

  const pendingFlags = useRef(new Set<Promise<void>>());
  const [flagDeliveryFailed, setFlagDeliveryFailed] = useState(false);
  const [violationCount, setViolationCount] = useState(0);
  const [integrity, setIntegrity] = useState(100);
  // Read by `onEvent` (which is created once) to tell whether the next violation could end the exam.
  const violationCountRef = useRef(0);
  violationCountRef.current = violationCount;
  const violationLimitRef = useRef(0);
  violationLimitRef.current = violationLimit;
  // `keep`: stays until the exam ends. Other banners (a warning) fade after BANNER_MS so an old warning is not left on the page.
  const [banner, setBanner] = useState<{ msg: string; level: "warn" | "crit"; keep?: boolean } | null>(null);
  const [flagged, setFlagged] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  // "break" = a rest break granted by the proctor (accommodation); integrity flags are ignored
  // while it lasts and for a minute after it ends (graceUntilRef), so it can never cost the student.
  const [pauseReason, setPauseReason] = useState<"break" | "proctor" | null>(null);
  const graceUntilRef = useRef(0);
  const [geofencePauseAuto, setGeofencePauseAuto] = useState(false);
  const [geofenceLocked, setGeofenceLocked] = useState(false);
  const [proctorMsgs, setProctorMsgs] = useState<{ id: string; text: string; at: string }[]>([]);
  const [dismissedMsgs, setDismissedMsgs] = useState<Set<string>>(new Set());
  const [online, setOnline] = useState(() => typeof navigator !== "undefined" ? navigator.onLine : true);
  // Lifted here (not local to <Calculator>) so the display/history survive question
  // navigation when the exam's "remember state between questions" setting is on.
  const [calcState, setCalcState] = useState<CalcState>(INITIAL_CALC_STATE);

  const offlineWrites = useRef<Promise<void>>(Promise.resolve());
  const sync = useAnswerSync(attemptId);
  const reader = useReadAloud();
  const bandwidth = useBandwidthManager();
  const bandwidthRef = useRef(bandwidth);
  bandwidthRef.current = bandwidth;

  // Use batched uploads when not on a high-quality connection to reduce HTTP overhead.
  // The batch endpoint piggybacks control state, so we get pause/terminate/messages
  // updates without a separate polling request.
  const useBatching = bandwidth.tier !== "high" && proctored;

  // Handler for control state updates from batched responses
  const handleControlUpdate = useCallback((c: ControlState) => {
    if (c.terminated && !submittedRef.current) {
      submittedRef.current = true;
      document.exitFullscreen?.().catch(() => {});
      navigate(`/attempts/${attemptId}/result`, { replace: true, state: { terminated: true, reason: c.terminationReason } });
      return;
    }
    if (pausedRef.current && !c.paused) graceUntilRef.current = Date.now() + 60_000;
    pausedRef.current = c.paused;
    setPaused(c.paused);
    setPauseReason(c.pauseReason ?? null);
    setGeofencePauseAuto(c.geofencePauseAuto);
    setGeofenceLocked(c.geofenceLocked);
    setProctorMsgs(c.messages);
    setData((d) => (d && d.deadlineAt !== c.deadlineAt ? { ...d, deadlineAt: c.deadlineAt, serverNow: c.serverNow } : d));
  }, [attemptId, navigate]);

  // The latest submit function, for timers and callbacks that must not be recreated whenever submit is (see the note above `submit`).
  const submitRef = useRef<(auto?: boolean) => Promise<void>>(undefined);

  const batch = useBatchedUploader({
    attemptId: attemptId ?? "",
    tier: bandwidth.tier,
    enabled: useBatching && !!attemptId && !!data,
    onControlUpdate: handleControlUpdate,
    onFlushComplete: (success, latencyMs) => {
      if (success) bandwidth.reportSuccess(latencyMs);
      else bandwidth.reportFailure();
    },
  });

  // Offline sync: durable storage with IndexedDB for crash/offline recovery
  const offlineSync = useOfflineSync({
    attemptId: attemptId ?? "",
    examTitle: data?.exam.title,
    enabled: !!attemptId && !!data,
    onRecovery: (recovered) => {
      // Merge recovered answers into current state
      setAnswers((prev) => ({ ...prev, ...recovered }));
    },
  });

  // "N pending" only shows once answers have been waiting a while — a moment between answering and the upload doesn't count.
  const pendingLingers = useSustained(offlineSync.status === "pending", 8000);

  // Remember the latest time this computer's clock showed while the exam was open, so setting the clock back can't hand out extra
  // time when the saved exam is reopened offline (see examPackage.ts).
  useEffect(() => {
    if (!attemptId || !data) return;
    noteExamTick(attemptId);
    const id = window.setInterval(() => noteExamTick(attemptId), 10_000);
    return () => window.clearInterval(id);
  }, [attemptId, !!data]);

  // When the connection is down, ask the browser to hand the saved answers in as soon as it is back — even if this page has been
  // closed by then (see backgroundDelivery.ts). Done only when something is wrong, so a normal exam sends nothing extra.
  useEffect(() => {
    if (offlineSync.status === "offline" || offlineSync.status === "error") void requestBackgroundDelivery();
  }, [offlineSync.status]);
  useEffect(() => {
    const onPageHide = () => { if (offlineSync.unsyncedCount > 0) void requestBackgroundDelivery(0); };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [offlineSync.unsyncedCount]);

  // Soft background music during a proctor-granted REST BREAK only (never a plain pause or a
  // geofence pause). The student can switch it off on the break screen; the choice is remembered.
  const [musicOn, setMusicOn] = useState<boolean>(() => { try { return localStorage.getItem("orcalis-break-music") !== "off"; } catch { return true; } });
  useEffect(() => { try { localStorage.setItem("orcalis-break-music", musicOn ? "on" : "off"); } catch { /* storage unavailable */ } }, [musicOn]);
  useBreakMusic(paused && pauseReason === "break" && !geofencePauseAuto && musicOn);
  // Stop speaking when the question changes or the exam is paused.
  useEffect(() => { reader.stop(); }, [idx, paused, reader.stop]);

  // Text size the student chooses for themselves, remembered on this device. It works by
  // scaling the page's root font size while the exam is open, so everything sized in rem
  // (question text, answers, buttons, spacing) grows together; it is put back on exit.
  const [textScale, setTextScale] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem(TEXT_SCALE_KEY));
      return (TEXT_SCALES as readonly number[]).includes(v) ? v : 1;
    } catch { return 1; }
  });
  useEffect(() => {
    document.documentElement.style.fontSize = `${16 * textScale}px`;
    try { localStorage.setItem(TEXT_SCALE_KEY, String(textScale)); } catch { /* storage unavailable */ }
    return () => { document.documentElement.style.fontSize = ""; };
  }, [textScale]);
  const scaleIdx = Math.max(0, (TEXT_SCALES as readonly number[]).indexOf(textScale));
  const stepScale = (dir: -1 | 1) => setTextScale(TEXT_SCALES[Math.min(TEXT_SCALES.length - 1, Math.max(0, scaleIdx + dir))]);

  // Keep the current question's button visible inside the (scrollable) question list.
  const paletteRefs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => { paletteRefs.current[idx]?.scrollIntoView({ block: "nearest" }); }, [idx]);

  const onEvent = useCallback((e: LockdownEvent) => {
    if (!attemptId) return;
    // Once a submission/termination has begun, the exam is over — ignore any
    // further flags. This prevents a false "Fullscreen Exit" (and similar
    // teardown artefacts) being recorded when WE call exitFullscreen() as part
    // of finishing the exam. Real in-exam flags are unaffected.
    if (submittedRef.current) return;
    // Paused (rest break) or just resumed: nothing counts. The server ignores these too.
    if (pausedRef.current || Date.now() < graceUntilRef.current) return;

    if (e.severity === "info") {
      sendBeaconJson(`/attempts/${attemptId}/proctor-event`, e);
      return;
    }

    // If this violation could be the one that ends the exam (zero tolerance, or one short of the limit), cover the screen with
    // "Submitting…" right away instead of leaving the exam sitting there until the server answers. If the server then says it did
    // not end the exam (for example the flag was not counted), the screen goes away again.
    const mayEndExam = violationLimitRef.current <= 0 || violationCountRef.current + 1 >= violationLimitRef.current;
    if (mayEndExam) setAutoSubmitting(true);

    // Violations need an acknowledgement even when other proctor data is batched.
    const delivery = api.post<{
      counted?: boolean;
      flagCount?: number;
      integrity?: number;
      autoSubmitted?: boolean;
      terminationReason?: string;
    }>(`/attempts/${attemptId}/proctor-event`, e).then((receipt) => {
      const { flagCount, integrity } = receipt;
      if (receipt.counted && flagCount !== undefined && integrity !== undefined) {
        // Responses can reach the browser in a different order than the writes.
        setViolationCount((current) => Math.max(current, flagCount));
        setIntegrity((current) => Math.min(current, integrity));
      }
      if (receipt.autoSubmitted && !submittedRef.current) {
        submittedRef.current = true;
        document.exitFullscreen?.().catch(() => {});
        navigate(`/attempts/${attemptId}/result`, { replace: true, state: { terminated: true, reason: receipt.terminationReason } });
      } else if (mayEndExam && !submittedRef.current) {
        setAutoSubmitting(false); // it did not end the exam after all
      }
    }).catch(() => {
      setFlagDeliveryFailed(true);
      if (mayEndExam && !submittedRef.current) setAutoSubmitting(false);
    }).finally(() => pendingFlags.current.delete(delivery));
    pendingFlags.current.add(delivery);
  }, [attemptId, navigate]);

  // The camera and sound checks ask `onCameraEvent`, which is created once and reads whether fullscreen has been entered through a
  // ref, so those checks are not restarted every time the page re-renders. Nothing is watched until fullscreen has been entered.
  const canMonitorRef = useRef(true);
  const onCameraEvent = useCallback((event: LockdownEvent) => {
    if (canMonitorRef.current) onEvent(event);
  }, [onEvent]);
  const { videoRef, cameraReady, faceStatus, error: cameraError } = useProctoring({
    active: !!data && proctored && (ld?.webcam ?? true),
    onEvent: onCameraEvent,
    audioMonitoring: ld?.audioMonitoring && !reader.speaking,
  });
  // While the browser's camera prompt is still open it holds the focus; the start-up window (shared/startGrace.ts) waits for it.
  const awaitingCamera = proctored && (ld?.webcam ?? true) && !cameraReady && !cameraError;
  const lockdown = useExamLockdown({ active: !!data && proctored, onEvent, rules: ld, holdFlags: awaitingCamera });
  const canMonitor = !(ld?.fullscreen ?? true) || lockdown.hasEnteredFullscreen;
  canMonitorRef.current = canMonitor;
  const geo = useGeofenceMonitor({
    active: !!data && proctored && !!ld?.requireGeofence && !!ld?.geofenceContinuousMonitoring,
    attemptId, intervalSec: ld?.geofenceCheckIntervalSec ?? 60,
  });
  // Not gated on `proctored` — the calculator and wake lock are opt-in exam
  // settings on their own, independent of whether webcam/lockdown proctoring
  // is also enabled for this exam.
  const wakeLock = useWakeLock({ active: !!data && !!ld?.wakeLockEnabled, attemptId });

  // When "remember state between questions" is off, reset the calculator on
  // every question change instead of carrying its value across (it's a single
  // persistent floating widget, not remounted per question, so without this it
  // would always remember regardless of the setting).
  useEffect(() => {
    if (!ld?.calculatorRememberState) setCalcState(INITIAL_CALC_STATE);
  }, [idx, ld?.calculatorRememberState]);

  // Load attempt.
  useEffect(() => {
    if (!attemptId) return;
    let cancelled = false;
    const show = (d: LoadResp, local: Record<string, string> = {}) => {
      if (d.attempt.status === "submitted") {
        navigate(`/attempts/${d.attempt.id}/result`, { replace: true });
        return;
      }
      setData(d);
      // The server's own count of confirmed violations, so a reload starts from the true number (absent in a copy kept on this computer).
      if (d.flagCount !== undefined) setViolationCount(d.flagCount);
      if (d.integrity !== undefined) setIntegrity(d.integrity);
      // Server answers, then answers kept on this computer, then any locally-buffered writes from a previous
      // session (crash/reload recovery) take precedence as the newer values.
      const persisted = sync.loadPersisted();
      setAnswers({ ...Object.fromEntries(d.answers.map((a) => [a.questionId, a.value])), ...local, ...persisted });
    };
    api.get<LoadResp>(`/attempts/${attemptId}`)
      .then((d) => {
        // Keep the exam on this computer, so a refresh or a lost connection later can't stop the student, and ask the browser not
        // to throw the saved data away. The pictures, audio and video follow quietly once the exam is on screen.
        void rememberExam(attemptId, d);
        void requestPersistentStorage();
        show(d);
        if (d.attempt.status === "in_progress") void prefetchExamMedia(d.questions, () => cancelled);
      })
      .catch(async (e) => {
        // No internet right now: reopen the copy saved when the exam started (the countdown is moved on by the time since).
        if (isNetworkFailure(e)) {
          const saved = await recallExam(attemptId);
          if (saved && !cancelled) {
            const local = Object.fromEntries((await getAllAnswers(attemptId)).map((a) => [a.questionId, a.value]));
            show(saved, local);
            return;
          }
        }
        setError(e instanceof Error ? e.message : "Could not open the exam.");
      });
    return () => { cancelled = true; };
    // sync's methods are useCallback-stable; depending on the object itself
    // would re-run this loader every render (a refetch loop), so it's omitted.
  }, [attemptId, navigate]);

  // `batch` and `offlineSync` are rebuilt on every render, so they are read through refs: listing them as dependencies made `submit`
  // a new function on every render, which re-ran every effect that uses it — after a violation the page re-rendered thousands of
  // times a second and the countdown kept restarting.
  const batchRef = useRef(batch);
  batchRef.current = batch;
  const offlineSyncRef = useRef(offlineSync);
  offlineSyncRef.current = offlineSync;

  const submit = useCallback(async (auto = false) => {
    if (submittedRef.current || !attemptId) return;
    const batch = batchRef.current;
    const offlineSync = offlineSyncRef.current;
    submittedRef.current = true;
    setSubmitting(true);
    if (auto) setAutoSubmitting(true); // cover the screen with "Submitting your exam" right away, before any network step
    setError(null);
    // The internet is down (or the school's server can't be reached): don't block the student. Their answers, and the fact that
    // they finished, are kept on this computer and handed in the moment the connection is back — by the receipt page, by the
    // browser's background sender, or the next time Oriole is opened. The receipt page tells them exactly where things stand.
    const finishLater = async () => {
      await markFinished(attemptId);
      void requestBackgroundDelivery(0);
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      navigate(`/attempts/${attemptId}/receipt`, { replace: true, state: { auto } });
    };
    try {
      await offlineWrites.current;
      // Make sure every buffered answer is persisted before we grade. Each way of saving is tried, nothing is dropped — but they run
      // at the SAME time rather than one after another (each one is a trip to the server, and they used to queue up behind each
      // other). When the exam is being ended for the student, the copy kept on this computer sends only the answers: the camera
      // pictures and flags are sent by the batch below (and a violation was already reported the moment it happened).
      const [saved, recovered] = await Promise.all([
        sync.flushNow(),                                               // the answers buffered while typing
        offlineSync.syncNow(auto ? { answersOnly: true } : undefined), // the copy kept on this computer (IndexedDB)
        useBatching ? batch.flushNow() : Promise.resolve(true),        // any queued flags and pictures
      ]);
      if (!saved || !recovered) { await finishLater(); return; }

      // Every violation the student triggered must reach the server before the exam is graded, so that a confirmed one is always
      // recorded as happening during the exam.
      await Promise.all(pendingFlags.current);
      let attempt: Attempt;
      try {
        ({ attempt } = await api.post<{ attempt: Attempt }>(`/attempts/${attemptId}/submit`));
      } catch (e) {
        if (isNetworkFailure(e)) { await finishLater(); return; }
        throw e;
      }

      // Cleanup offline storage after successful submit
      await offlineSync.cleanup();

      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      navigate(`/attempts/${attemptId}/result`, { replace: true, state: { auto, justSubmitted: true, terminated: attempt.terminated, reason: attempt.terminationReason } });
    } catch (e) {
      submittedRef.current = false;
      setError(e instanceof Error ? e.message : "Could not submit.");
      setSubmitting(false);
      setAutoSubmitting(false);
    }
  }, [attemptId, navigate, useBatching]);

  // Keep submitRef updated for callbacks that need it
  useEffect(() => { submitRef.current = submit; }, [submit]);

  // If the server reports the exam closed mid-save, finalize immediately.
  useEffect(() => { sync.onClosed(() => { void submitRef.current?.(true); }); }, []);

  // Track browser connectivity so we can block submit and show an offline banner.
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);

  // Countdown anchored to the SERVER's clock and deadline, ticked with a
  // monotonic clock (performance.now) so changing the system clock can't extend
  // the time. The server also hard-closes overdue attempts independently.
  useEffect(() => {
    if (!data) return;
    const deadline = new Date(data.deadlineAt).getTime();
    const serverNow = new Date(data.serverNow).getTime();
    const perfBase = performance.now();
    const tick = () => {
      if (pausedRef.current) return; // frozen while a proctor has paused the attempt
      const elapsed = performance.now() - perfBase;
      const ms = deadline - (serverNow + elapsed);
      setRemaining(Math.max(0, Math.floor(ms / 1000)));
      if (ms <= 0) void submitRef.current?.(true);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [data]);

  // Poll the live proctor control channel: pause/resume, messages, and termination.
  // When batching is enabled, control state is piggybacked on batch responses,
  // so we can poll less frequently (just as a fallback).
  useEffect(() => {
    if (!data || !attemptId) return;
    let alive = true;
    let failures = 0; // consecutive failed polls — drives the back-off below
    let timer: number | undefined;
    const poll = async () => {
      try {
        const c = await api.get<{ paused: boolean; pauseReason: "break" | "proctor" | null; terminated: boolean; terminationReason: string | null; messages: { id: string; text: string; at: string }[]; deadlineAt: string; serverNow: string; geofenceLocked: boolean; geofenceOutsideSince: string | null; geofencePauseAuto: boolean }>(`/attempts/${attemptId}/control`);
        if (!alive) return;
        failures = 0;
        if (c.terminated && !submittedRef.current) {
          submittedRef.current = true;
          if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
          navigate(`/attempts/${attemptId}/result`, { replace: true, state: { terminated: true, reason: c.terminationReason } });
          return;
        }
        if (pausedRef.current && !c.paused) graceUntilRef.current = Date.now() + 60_000; // resumed: a minute to settle back in
        pausedRef.current = c.paused;
        setPaused(c.paused);
        setPauseReason(c.pauseReason ?? null);
        setGeofencePauseAuto(c.geofencePauseAuto);
        setGeofenceLocked(c.geofenceLocked);
        setProctorMsgs(c.messages);
        // A pause/resume changes the deadline — refresh the countdown anchors when it does.
        setData((d) => (d && d.deadlineAt !== c.deadlineAt ? { ...d, deadlineAt: c.deadlineAt, serverNow: c.serverNow } : d));
      } catch { failures += 1; /* transient — try again, a little later each time */ }
    };
    // When batching is enabled, control state comes piggybacked on batch responses,
    // so we can poll much less frequently (30s instead of 8s) as a fallback.
    // This saves ~75% of control polling requests on slow connections.
    const baseInterval = useBatching ? 30_000 : 8_000;
    //
    // Scheduling: one request at a time (never overlapping), each wait randomised ±20% so
    // a whole class that started together does not hit the server in the same instant,
    // and doubling (up to 60s) while the server is failing, so a struggling server is not
    // hammered by every candidate retrying in lockstep.
    const loop = async () => {
      if (!alive) return;
      await poll();
      if (!alive) return;
      const base = failures > 0 ? Math.min(60_000, baseInterval * 2 ** failures) : baseInterval;
      timer = window.setTimeout(loop, base * (0.8 + Math.random() * 0.4));
    };
    timer = window.setTimeout(loop, baseInterval * (0.8 + Math.random() * 0.4));
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [data, attemptId, navigate, useBatching]);

  // Only the server enforces the configured limit, using saved violations.
  useEffect(() => {
    if (violationCount === 0) return;
    // Setting the very same banner again must not count as a change (a new object every time would re-render the page again).
    const show = (msg: string, level: "warn" | "crit", keep?: boolean) =>
      setBanner((cur) => (cur && cur.msg === msg && cur.level === level && cur.keep === keep ? cur : { msg, level, keep }));
    if (violationCount >= Math.max(1, violationLimit)) {
      show(violationLimit === 0 ? "Malpractice detected — your exam is being submitted." : "Violation limit reached — your exam is being submitted.", "crit", true);
    } else if (violationCount === violationLimit - 1) {
      show(`Final warning — one more violation will auto-submit your exam (${violationCount}/${violationLimit}).`, "crit");
    } else {
      show(`Integrity violation recorded (${violationCount}/${violationLimit}). Stay in fullscreen and don't switch away.`, "warn");
    }
  }, [violationCount, violationLimit]);

  // A warning is not left on the page for the rest of the exam: it fades after a while. (The ones saying the exam is being submitted
  // stay — see `keep`.) Keyed on the words, so a warning that is shown again starts its time again.
  useEffect(() => {
    if (!banner || banner.keep) return;
    const msg = banner.msg;
    const id = window.setTimeout(() => setBanner((cur) => (cur && cur.msg === msg ? null : cur)), BANNER_MS);
    return () => window.clearTimeout(id);
  }, [banner?.msg, banner?.keep]);

  // Periodic webcam snapshot upload for the live proctoring wall.
  // Uses adaptive settings based on connection quality to minimize bandwidth.
  // When batching is enabled, snapshots are queued and sent with other data.
  const webcamEnabled = ld?.webcam ?? true;
  const snapshotTier = bandwidth.tier;
  const { queueSnapshot } = batch;
  useEffect(() => {
    if (!proctored || !cameraReady || !webcamEnabled || !attemptId) return;
    const config = getSnapshotConfig(snapshotTier);

    let stopped = false;
    let failureBackoff = 1; // Multiplier for delay after failures
    let timer: number | undefined;

    const schedule = (baseMs: number) => {
      // Randomize ±20% to prevent synchronized uploads from many candidates
      timer = window.setTimeout(capture, baseMs * (0.8 + Math.random() * 0.4));
    };

    const capture = async () => {
      if (stopped) return;

      const v = videoRef.current;
      if (!v || !navigator.onLine) {
        schedule(5_000);
        return;
      }

      // Capture with adaptive settings (resolution, quality, grayscale)
      const result = captureAdaptiveSnapshot(v, config);

      if (!result) {
        schedule(5_000);
        return;
      }

      // When batching is enabled, queue the snapshot instead of sending immediately
      if (useBatching) {
        queueSnapshot({ image: result.dataUrl, capturedAt: Date.now() });
        // Schedule next capture - no backoff needed since batching handles retries
        schedule(config.intervalMs);
        return;
      }

      // Direct upload mode (high bandwidth)
      const startTime = performance.now();

      try {
        await api.post(`/attempts/${attemptId}/snapshot`, { image: result.dataUrl });
        if (stopped) return;

        // Report success to bandwidth manager (may trigger tier upgrade)
        const latency = performance.now() - startTime;
        bandwidthRef.current.reportSuccess(latency);

        // Reset failure backoff on success
        failureBackoff = 1;

        // Schedule next capture at tier-appropriate interval
        schedule(config.intervalMs);
      } catch {
        if (stopped) return;
        // Report failure to bandwidth manager (may trigger tier degradation)
        bandwidthRef.current.reportFailure();

        // Exponential backoff on failures, capped at 2 minutes
        failureBackoff = Math.min(4, failureBackoff * 2);
        schedule(config.intervalMs * failureBackoff);
      }
    };

    // First frame at a random moment in the first ~15s
    timer = window.setTimeout(capture, 2_000 + Math.random() * 13_000);

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
    // Keep the capture timer across countdown renders; only restart for a capture setting change.
  }, [proctored, cameraReady, attemptId, webcamEnabled, videoRef, snapshotTier, useBatching, queueSnapshot]);

  // Check-in has the hard block. Keep the existing server policy if the
  // heuristic also detects private browsing during the session.
  const readyForPrivateCheck = !!data && proctored && canMonitor;
  useEffect(() => {
    if (!readyForPrivateCheck || !attemptId) return;
    let done = false;
    detectIncognito().then((isPrivate) => {
      if (isPrivate && !done) {
        onEvent({ type: "incognito", severity: "high", message: "Private / incognito browsing detected during the exam." });
      }
    });
    return () => { done = true; };
  }, [readyForPrivateCheck, attemptId, onEvent]);

  const saveAnswer = (questionId: string, value: string) => {
    if (submittedRef.current) return;
    setAnswers((prev) => ({ ...prev, [questionId]: value }));
    // Both copies carry the same "set at" number, so the server can tell which of two arrivals is the newer answer.
    const at = answerStamp();
    sync.setAnswer(questionId, value, at); // resilient: buffered, retried, persisted
    // Also save to IndexedDB for extra durability (crash recovery)
    // The writes are chained so that submitting can wait for every one of them to land before it checks what is still unsent.
    offlineWrites.current = Promise.allSettled([offlineWrites.current, offlineSync.queueAnswer(questionId, value, at)])
      .then(() => undefined);
  };

  const toggleFlag = (qid: string) =>
    setFlagged((prev) => { const n = new Set(prev); n.has(qid) ? n.delete(qid) : n.add(qid); return n; });

  const isAnswered = useCallback((qq: PublicQuestion) => {
    const v = answers[qq.id] ?? "";
    const effType = qq.type === "media_comprehension" ? qq.answerFormat : qq.type;
    if (effType === "multi_select" || effType === "matching" || effType === "ordering" || effType === "cloze") {
      try { const a = JSON.parse(v || "[]"); return Array.isArray(a) && a.some((x) => String(x ?? "").trim() !== ""); } catch { return false; }
    }
    return v.trim().length > 0;
  }, [answers]);
  const answeredCount = useMemo(
    () => (data ? data.questions.filter(isAnswered).length : 0),
    [data, isAnswered],
  );
  const unanswered = useMemo(
    () => (data ? data.questions.map((q, i) => ({ q, i })).filter(({ q }) => !isAnswered(q)) : []),
    [data, isAnswered],
  );

  // Manual submit goes through a review modal; auto-submit (time/violations) doesn't.
  const requestSubmit = () => setConfirmOpen(true);

  if (error && !data) return <Centered>{error}</Centered>;
  if (!data) return <div className="min-h-screen p-4 sm:p-6"><ContentSkeleton variant="exam-session" /></div>;

  const q = data.questions[idx];
  const section = (data.exam.sections ?? []).find((s) => s.id === q.sectionId) ?? null;
  const totalSecs = remaining ?? 0;
  const hrs  = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;
  const lowTime = remaining !== null && remaining <= 300; // 5-minute warning

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      {/* The exam is being ended for the student (violation, time up, closed by the school). Above every other screen — including
          "locked to fullscreen", which used to stay up and ask them to go back while the exam was already being handed in. */}
      {autoSubmitting && (
        <div className="fixed inset-0 z-[80] flex flex-col items-center justify-center gap-4 bg-[var(--color-navy)] text-white" role="alert" aria-live="assertive">
          <Loader2 className="h-9 w-9 animate-spin" />
          <p className="text-xl font-bold">{t("run.submitting")}</p>
          <p className="max-w-md text-center text-sm text-white/70">
            {banner?.keep ? banner.msg : "Your exam is being handed in. Please wait — do not close this window."}
          </p>
        </div>
      )}

      {/* Proctor pause — freezes the exam until resumed (or geofence auto-pause, until the candidate returns) */}
      {paused && (
        <div className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-4 bg-[var(--color-navy)] text-white">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white/15">
            {geofencePauseAuto ? <MapPin className="h-7 w-7" /> : pauseReason === "break" ? <Coffee className="h-7 w-7" /> : <PauseIcon className="h-7 w-7" />}
          </div>
          <p className="text-xl font-bold">{geofencePauseAuto ? t("run.geofencePausedTitle") : pauseReason === "break" ? "Rest break" : t("run.pausedTitle")}</p>
          <p className="max-w-md text-center text-sm text-white/70">
            {geofencePauseAuto
              ? t("run.geofencePausedBody")
              : pauseReason === "break"
                ? "Take the time you need. Your timer is stopped, and nothing you do during this break counts against you. Your proctor will restart the exam when you are ready — you do not need to do anything."
                : "A proctor has paused your session. Your timer is frozen — please wait, do not close this window. The exam will resume automatically."}
          </p>
          <span className="inline-flex items-center gap-2 text-xs text-white/60">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {geofencePauseAuto ? t("run.geofenceWaitingReturn") : pauseReason === "break" ? "Waiting for your proctor to resume…" : "Waiting for the proctor…"}
          </span>
          {pauseReason === "break" && !geofencePauseAuto && (
            <button type="button" onClick={() => setMusicOn((v) => !v)} aria-pressed={musicOn}
              className="mt-1 inline-flex items-center gap-2 rounded-full border border-white/25 px-4 py-2 text-sm font-semibold text-white/90 transition hover:bg-white/10">
              {musicOn ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />} {musicOn ? "Calm music: on" : "Calm music: off"}
            </button>
          )}
        </div>
      )}

      {/* Geofence lock — blocks the exam UI while outside the approved area; unlike a
          pause, the timer keeps running (a stricter policy than "pause"). */}
      {geofenceLocked && !paused && (
        <div className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-4 bg-[var(--color-navy)] text-white">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-rose-500/20"><MapPin className="h-7 w-7 text-rose-300" /></div>
          <p className="text-xl font-bold">{t("run.geofenceLockedTitle")}</p>
          <p className="max-w-md text-center text-sm text-white/70">{t("run.geofenceLockedBody")}</p>
          <span className="inline-flex items-center gap-2 text-xs text-white/60"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("run.geofenceWaitingReturn")}</span>
        </div>
      )}

      {/* Lockdown: screen-blank on focus loss / screenshot (anti-peek deterrent) */}
      {proctored && lockdown.obscured && lockdown.fullscreen && (
        <div className="fixed inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-[var(--color-navy)] text-white">
          <EyeOff className="h-10 w-10" />
          <p className="text-lg font-semibold">Exam content hidden</p>
          <p className="max-w-sm text-center text-sm text-white/70">
            Return focus to the exam window to continue. This interruption has been logged.
          </p>
        </div>
      )}

      {/* Lockdown: fullscreen is required for proctored exams */}
      {proctored && (ld?.fullscreen ?? true) && !lockdown.fullscreen && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-[var(--color-navy)] text-white">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--card)]/15"><Lock className="h-7 w-7" /></div>
          <p className="text-xl font-bold">{lockdown.hasEnteredFullscreen ? "This exam is locked to fullscreen" : "Enter fullscreen to begin"}</p>
          <p className="max-w-md text-center text-sm text-white/70">
            {lockdown.hasEnteredFullscreen
              ? "You left fullscreen mode. Re-enter fullscreen to continue your exam — your time keeps running and this was recorded."
              : "This exam is taken in fullscreen. Click the button to go into fullscreen and continue — your time keeps running. Nothing has been recorded against you."}
          </p>
          <button onClick={lockdown.requestFullscreen} className="btn btn-primary mt-1 h-11">
            <Maximize className="h-4 w-4" /> {lockdown.hasEnteredFullscreen ? "Return to fullscreen" : "Enter fullscreen"}
          </button>
        </div>
      )}

      {/* Lockdown: a second display is not allowed in a proctored exam */}
      {proctored && (ld?.tabSwitchDetection ?? true) && (ld?.blockSecondScreen ?? true) && lockdown.extraDisplay && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-[var(--color-navy)] text-white">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--card)]/15"><Lock className="h-7 w-7" /></div>
          <p className="text-xl font-bold">Disconnect additional displays</p>
          <p className="max-w-md text-center text-sm text-white/70">
            A second screen was detected. Proctored exams must run on a single display — disconnect any extra monitors to continue. Your time keeps running, and if it stays connected it is recorded as a violation.
          </p>
        </div>
      )}

      {/* Exam top bar */}
      <header className="sticky top-0 z-20 border-b border-[var(--border)] bg-[var(--card)]">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-600 text-white"><ShieldCheck className="h-5 w-5" /></div>
            <div>
              <p className="text-sm font-semibold leading-tight">{data.exam.title}</p>
              <p className="text-xs text-[var(--muted)]">{data.exam.code}</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="flex items-center rounded-xl border border-[var(--border)] bg-[var(--bg)]" role="group" aria-label="Text size">
              <button type="button" onClick={() => stepScale(-1)} disabled={scaleIdx === 0} aria-label="Make text smaller" title="Smaller text"
                className="rounded-l-xl px-2.5 py-2 text-xs font-bold hover:bg-[var(--card-2)] disabled:opacity-40">A−</button>
              <span className="hidden min-w-[2.75rem] border-x border-[var(--border)] px-1 py-2 text-center text-xs font-semibold tabular-nums sm:inline-block" aria-live="polite" title="Text size">{Math.round(textScale * 100)}%</span>
              <button type="button" onClick={() => stepScale(1)} disabled={scaleIdx === TEXT_SCALES.length - 1} aria-label="Make text larger" title="Larger text"
                className="rounded-r-xl px-2.5 py-2 text-base font-bold leading-none hover:bg-[var(--card-2)] disabled:opacity-40">A+</button>
            </div>
            {/* The detailed indicator only appears when the student needs to know something (offline, a failed sync, answers still
                waiting). The routine background save after every answer ("syncing") stays on the quiet SaveChip, so the header
                doesn't flash a blue "Syncing…" pill each time they answer. */}
            {(offlineSync.status === "offline" || offlineSync.status === "error" || pendingLingers) ? (
              <OfflineIndicator
                status={offlineSync.status}
                unsyncedCount={offlineSync.unsyncedCount}
                offlineDuration={offlineSync.offlineDuration}
                onRetry={() => offlineSync.syncNow()}
              />
            ) : (
              <SaveChip state={sync.state} />
            )}
            {proctored && bandwidth.tier !== "high" && (
              <ConnectionIndicator tier={bandwidth.tier} degraded={bandwidth.degraded} />
            )}
            {proctored && (
              <span className="hidden items-center gap-1.5 rounded-full bg-brand-500/15 px-2.5 py-1 text-[11px] font-semibold text-[var(--lime-text)] sm:inline-flex" title="Copy, paste, screenshots and tab-switching are disabled and logged.">
                <Lock className="h-3 w-3" /> {t("run.locked")}
              </span>
            )}
            <div className={clsx("flex items-center gap-2 rounded-xl px-3.5 py-2 font-display text-[15px] font-semibold tabular-nums",
              lowTime ? "bg-rose-500/15 text-rose-400" : "bg-[var(--bg)] text-[var(--fg)]")}>
              <Clock className={clsx("h-4 w-4", lowTime && "animate-pulse")} />
              {hrs > 0 && `${hrs}:`}{String(mins).padStart(2, "0")}:{String(secs).padStart(2, "0")}
            </div>
          </div>
        </div>
      </header>

      {error && <div role="alert" className="mx-auto mt-3 max-w-6xl px-4 text-rose-400">{error}</div>}

      {flagDeliveryFailed && proctored && (
        <div role="status" className="mx-auto mt-3 max-w-6xl px-4 text-amber-400">The server did not confirm one or more violations. The count shows confirmed violations only.</div>
      )}

      {banner && proctored && (
        <div className={clsx("mx-auto mt-3 flex max-w-6xl items-center gap-2 rounded-xl px-4 py-3 text-sm font-medium",
          banner.level === "crit" ? "bg-rose-500/15 text-rose-400 ring-1 ring-rose-500/30" : "bg-amber-500/15 text-amber-400 ring-1 ring-amber-500/30")}>
          <AlertTriangle className="h-4 w-4 shrink-0" /> {banner.msg}
        </div>
      )}

      {/* Geofence exit warning — shown from the first outside checkpoint until the grace
          period runs out (or the candidate returns). Not shown once already paused/locked
          for it, since the full-screen overlays above already communicate the state. */}
      {geo.allowed === false && !paused && !geofenceLocked && (
        <div className="mx-auto mt-3 flex max-w-6xl items-center gap-2 rounded-xl bg-amber-500/15 px-4 py-3 text-sm font-medium text-amber-400 ring-1 ring-amber-500/30">
          <MapPin className="h-4 w-4 shrink-0" />
          <span className="flex-1">
            {geo.reason ?? t("run.geofenceOutsideBanner")}
            {geo.graceRemainingSec !== null && geo.policy !== "warn" && (
              <> {t("run.geofenceReturnWithin", { seconds: geo.graceRemainingSec })}</>
            )}
          </span>
        </div>
      )}

      {/* Offline banner — shown when offline or having sync issues */}
      {(offlineSync.status === "offline" || offlineSync.status === "error" || (offlineSync.status === "pending" && offlineSync.unsyncedCount > 3)) && (
        <div className="mx-auto mt-3 max-w-6xl">
          <OfflineBanner
            status={offlineSync.status}
            unsyncedCount={offlineSync.unsyncedCount}
            offlineDuration={offlineSync.offlineDuration}
            onRetry={() => offlineSync.syncNow()}
          />
        </div>
      )}

      {/* Screen Wake Lock unsupported — non-blocking, the exam continues either way */}
      {ld?.wakeLockEnabled && ld?.wakeLockFailureAction !== "continue" && !wakeLock.supported && (
        <div className="mx-auto mt-3 flex max-w-6xl items-center gap-2 rounded-xl bg-amber-500/15 px-4 py-3 text-sm font-medium text-amber-400 ring-1 ring-amber-500/30">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>Your browser does not support Screen Wake Lock. Your screen may turn off according to your device settings.</span>
        </div>
      )}

      {/* Messages from the proctor */}
      {proctorMsgs.filter((m) => !dismissedMsgs.has(m.id)).map((m) => (
        <div key={m.id} className="mx-auto mt-3 flex max-w-6xl items-start gap-2 rounded-xl bg-brand-500/15 px-4 py-3 text-sm font-medium text-[var(--lime-text)] ring-1 ring-brand-500/30">
          <MessageSquare className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="flex-1"><span className="font-semibold">Proctor:</span> {m.text}</span>
          <button onClick={() => setDismissedMsgs((s) => new Set(s).add(m.id))} className="shrink-0 text-[var(--lime-text)] opacity-70 hover:opacity-100"><X className="h-4 w-4" /></button>
        </div>
      ))}

      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 px-5 py-6 lg:grid-cols-[1fr_300px]">
        {/* Question area */}
        <div>
          {section && (
            <div className="mb-3 rounded-[3px] border border-brand-500/30 bg-brand-500/10 px-4 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--lime-text)]">{section.title}</p>
                {section.timeLimitMinutes ? <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--lime-text)]"><Clock className="h-3 w-3" /> Suggested {section.timeLimitMinutes} min</span> : null}
              </div>
              {section.instructions && <p className="mt-0.5 text-xs text-[var(--muted)]">{section.instructions}</p>}
            </div>
          )}
          <div className="card p-6">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-[var(--lime-text)]">
                Question {idx + 1} of {data.questions.length}
              </span>
              <div className="flex items-center gap-3">
                {reader.supported && (
                  <button type="button" onClick={() => (reader.speaking ? reader.stop() : reader.speak(speechTextFor(q)))}
                    aria-pressed={reader.speaking}
                    className={clsx("inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition",
                      reader.speaking ? "border-brand-500 bg-brand-500/15 text-[var(--lime-text)]" : "border-[var(--border)] text-[var(--fg)] hover:bg-[var(--card-2)]")}
                    title={reader.speaking ? "Stop reading" : "Read this question and its answers out loud"}>
                    {reader.speaking ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                    {reader.speaking ? "Stop" : "Read aloud"}
                  </button>
                )}
                <button onClick={() => toggleFlag(q.id)}
                  className={clsx("inline-flex items-center gap-1.5 text-xs font-medium transition",
                    flagged.has(q.id) ? "text-amber-400" : "text-[var(--muted)] hover:text-[var(--fg)]")}
                  title="Flag this question to revisit before submitting">
                  <Flag className={clsx("h-3.5 w-3.5", flagged.has(q.id) && "fill-amber-400")} />
                  {flagged.has(q.id) ? "Flagged" : "Flag"}
                </button>
                <span className="text-xs text-[var(--muted)]">{q.points} points</span>
              </div>
            </div>
            <h2 className="mt-3 text-lg font-semibold leading-snug"><MathText>{q.prompt}</MathText></h2>

            <div className="mt-5 space-y-2.5">
              {q.type === "media_comprehension" ? (
                <MediaComprehensionAnswer q={q} attemptId={attemptId} value={answers[q.id] ?? ""} onChange={(v) => saveAnswer(q.id, v)}
                  allQuestions={data.questions} codeRunner={data.codeRunner} />
              ) : (
                <AnswerArea q={q} value={answers[q.id] ?? ""} onChange={(v) => saveAnswer(q.id, v)} codeRunner={data.codeRunner} />
              )}
              {(q.type === "multi_select" || (q.type === "media_comprehension" && q.answerFormat === "multi_select")) && (
                <p className="text-xs text-[var(--muted)]">Select all that apply.</p>
              )}
            </div>
          </div>

          {/* Pinned to the bottom of the screen so Previous / Next / Submit are always in reach,
              however long the question is — no scrolling down to move on. */}
          <div className="sticky bottom-0 z-10 -mx-5 mt-4 flex items-center justify-between border-t border-[var(--border)] bg-[var(--bg)] px-5 py-3">
            <button className="btn btn-outline" disabled={idx === 0} onClick={() => setIdx((i) => i - 1)}>
              <ChevronLeft className="h-4 w-4" /> Previous
            </button>
            {idx < data.questions.length - 1 ? (
              <button className="btn btn-primary" onClick={() => setIdx((i) => i + 1)}>
                Next <ChevronRight className="h-4 w-4" />
              </button>
            ) : (
              <button className="btn btn-primary" disabled={submitting || !online} onClick={requestSubmit}
                title={!online ? "You're offline — reconnect to submit" : undefined}>
                {submitting ? <><Loader2 className="h-4 w-4 animate-spin" /> {t("run.submitting")}</> : !online ? <><WifiOff className="h-4 w-4" /> Offline</> : <><Send className="h-4 w-4" /> {t("run.submitExam")}</>}
              </button>
            )}
          </div>
        </div>

        {/* Proctoring + navigator sidebar */}
        <aside className="space-y-4 lg:sticky lg:top-[5rem] lg:max-h-[calc(100vh-6rem)] lg:self-start lg:overflow-y-auto">
          {proctored && (
            <div className="card overflow-hidden">
              <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-2 text-xs font-semibold">
                <span className="inline-flex items-center gap-1.5"><ShieldCheck className="h-3.5 w-3.5 text-[var(--lime-text)]" /> Proctoring</span>
                <span className="inline-flex h-2 w-2 rounded-full bg-rose-500 animate-pulse" title="Recording" />
              </div>
              <div className="relative aspect-video bg-black">
                <video ref={videoRef} muted playsInline className="h-full w-full object-cover" />
                {!cameraReady && <div className="absolute inset-0 flex items-center justify-center text-xs text-white/60">Camera…</div>}
              </div>
              <div className="space-y-1 px-3 py-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">Face</span>
                  <span className={clsx("font-medium",
                    faceStatus === "ok" ? "text-emerald-400" : faceStatus === "unsupported" ? "text-[var(--muted)]" : "text-amber-400")}>
                    {faceStatus === "ok" ? "Detected" : faceStatus === "no_face" ? "Not visible" : faceStatus === "multiple" ? "Multiple" : faceStatus === "unsupported" ? "N/A" : "…"}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">Flags</span>
                  <span className={clsx("inline-flex items-center gap-1 font-medium", violationCount > 0 ? "text-amber-400" : "text-emerald-400")}>
                    {violationCount > 0 && <AlertTriangle className="h-3 w-3" />}{violationCount}{violationLimit ? `/${violationLimit}` : ""}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">Integrity</span>
                  <span className={clsx("font-semibold", integrity >= 80 ? "text-emerald-400" : integrity >= 60 ? "text-amber-400" : "text-rose-400")}>
                    {integrity}
                  </span>
                </div>
              </div>
            </div>
          )}

          <div className="card p-4">
            <div className="flex items-center justify-between text-xs font-semibold">
              <span>Questions</span>
              <span className="text-[var(--muted)]">{answeredCount}/{data.questions.length} answered</span>
            </div>
            <div className="mt-3 max-h-[38vh] overflow-y-auto pr-1">
            <div className="grid grid-cols-6 gap-2 p-1">
              {data.questions.map((qq, i) => {
                const answered = isAnswered(qq);
                const isFlagged = flagged.has(qq.id);
                return (
                  <button
                    key={qq.id}
                    ref={(el) => { paletteRefs.current[i] = el; }}
                    onClick={() => setIdx(i)}
                    className={clsx(
                      "relative flex h-9 items-center justify-center rounded-lg text-xs font-semibold transition",
                      i === idx ? "bg-brand-600 text-white"
                        : answered ? "bg-brand-500/15 text-[var(--lime-text)]"
                        : "border border-[var(--border)] text-[var(--muted)] hover:bg-white/[0.03]",
                    )}
                  >
                    {i + 1}
                    {isFlagged && <Flag className="absolute -right-1 -top-1 h-3 w-3 fill-amber-400 text-amber-400" />}
                  </button>
                );
              })}
            </div>
            </div>
            <div className="mt-3 flex items-center justify-center gap-3 text-[10px] text-[var(--muted)]">
              <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-brand-500/40" /> Answered</span>
              <span className="inline-flex items-center gap-1"><Flag className="h-2.5 w-2.5 fill-amber-400 text-amber-400" /> Flagged</span>
            </div>
            <button className="btn btn-primary mt-4 w-full" disabled={submitting || !online} onClick={requestSubmit}
              title={!online ? "You're offline — reconnect to submit" : undefined}>
              {submitting ? <><Loader2 className="h-4 w-4 animate-spin" /> {t("run.submitting")}</> : !online ? <><WifiOff className="h-4 w-4" /> Offline</> : t("run.submitExam")}
            </button>
          </div>
        </aside>
      </div>

      {/* Pre-submit review */}
      {confirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-[4px] border border-[var(--border)] bg-[var(--card)] p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold">{t("run.submitConfirm")}</h2>
              <button onClick={() => setConfirmOpen(false)} className="rounded p-1 text-[var(--muted)] hover:text-[var(--fg)]"><X className="h-4 w-4" /></button>
            </div>
            <p className="mt-1 text-sm text-[var(--muted)]">You've answered <span className="font-semibold text-[var(--fg)]">{answeredCount} of {data.questions.length}</span> questions. This can't be undone.</p>

            {(unanswered.length > 0 || flagged.size > 0) && (
              <div className="mt-4 space-y-3">
                {unanswered.length > 0 && (
                  <div className="rounded-[3px] border p-3" style={{ borderColor: "color-mix(in oklch, var(--color-brand-500) 70%, transparent)", background: "color-mix(in oklch, var(--color-brand-500) 14%, transparent)" }}>
                    <p className="text-sm font-bold" style={{ color: "var(--lime-text)" }}>{unanswered.length} unanswered</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {unanswered.map(({ i }) => (
                        <button key={i} onClick={() => { setIdx(i); setConfirmOpen(false); }}
                          className="rounded-sm border px-2.5 py-1 text-sm font-bold hover:brightness-95"
                          style={{ color: "var(--lime-text)", borderColor: "var(--color-brand-500)", background: "color-mix(in oklch, var(--color-brand-500) 22%, var(--card))" }}>{i + 1}</button>
                      ))}
                    </div>
                  </div>
                )}
                {flagged.size > 0 && (
                  <div className="rounded-[3px] border border-[var(--border)] p-3">
                    <p className="text-xs font-semibold text-[var(--muted)]"><Flag className="mr-1 inline h-3 w-3 fill-amber-400 text-amber-400" />{flagged.size} flagged for review</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {data.questions.map((qq, i) => flagged.has(qq.id) ? (
                        <button key={qq.id} onClick={() => { setIdx(i); setConfirmOpen(false); }}
                          className="rounded-sm bg-white/[0.06] px-2 py-0.5 text-xs font-semibold hover:bg-white/[0.1]">{i + 1}</button>
                      ) : null)}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button onClick={() => setConfirmOpen(false)} className="btn btn-outline h-10">Keep working</button>
              <button onClick={() => { setConfirmOpen(false); submit(false); }} className="btn btn-primary h-10">
                <Send className="h-4 w-4" /> {t("run.submitExam")}
              </button>
            </div>
          </div>
        </div>
      )}

      {ld?.calculatorEnabled && attemptId && (
        <Calculator
          attemptId={attemptId}
          type={ld.calculatorType ?? "basic"}
          allowKeyboard={ld.calculatorAllowKeyboard ?? true}
          saveHistory={!!ld.calculatorSaveHistory}
          state={calcState}
          onStateChange={setCalcState}
        />
      )}
    </div>
  );
}

function SaveChip({ state }: { state: "saved" | "saving" | "error" | "offline" }) {
  const map = {
    saved:   { icon: Check,        text: "Received by school", cls: "text-emerald-400" },
    saving:  { icon: CloudUpload,  text: "Sending…",           cls: "text-[var(--muted)]" },
    error:   { icon: CloudOff,     text: "Saved on this computer — reconnecting…", cls: "text-amber-400" },
    offline: { icon: WifiOff,      text: "Offline — saved on this computer", cls: "text-amber-400" },
  } as const;
  const { icon: Icon, text, cls } = map[state];
  return (
    <span className={clsx("hidden items-center gap-1.5 text-[11px] font-medium sm:inline-flex", cls)} title="Your answers save automatically">
      <Icon className={clsx("h-3.5 w-3.5", state === "saving" && "animate-pulse")} /> {text}
    </span>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center gap-2 text-[var(--muted)]">{children}</div>
  );
}

/* ─────────────────────── New question-type answers ─────────────────────── */

/** The full per-type answer renderer, extracted so media_comprehension can
 *  delegate to it (with `type` swapped for `answerFormat`) instead of
 *  duplicating every format's UI a second time. */
function AnswerArea({ q, value, onChange, codeRunner }: { q: PublicQuestion; value: string; onChange: (v: string) => void; codeRunner?: boolean }) {
  if (q.type === "matching") return <MatchingAnswer q={q} value={value} onChange={onChange} />;
  if (q.type === "ordering") return <OrderingAnswer q={q} value={value} onChange={onChange} />;
  if (q.type === "cloze") return <ClozeAnswer q={q} value={value} onChange={onChange} />;
  if (q.type === "hotspot") return <HotspotAnswer q={q} value={value} onChange={onChange} />;
  if (q.type === "file_upload") return <FileUploadAnswer value={value} onChange={onChange} />;
  if (q.type === "short") {
    return <input className="input" placeholder="Type your answer…" value={value} onChange={(e) => onChange(e.target.value)} />;
  }
  if (q.type === "numeric" || q.type === "parameterized") {
    return <input className="input max-w-xs" type="number" step="any" inputMode="decimal" placeholder="Enter a number…" value={value} onChange={(e) => onChange(e.target.value)} />;
  }
  if (q.type === "code") return <CodeAnswer q={q} value={value} onChange={onChange} runner={codeRunner} />;
  if (q.type === "essay") {
    return <textarea className="input min-h-[200px] resize-y leading-relaxed" placeholder="Write your answer…" value={value} onChange={(e) => onChange(e.target.value)} />;
  }
  if (q.type === "multi_select") {
    let picked: string[] = [];
    try { picked = JSON.parse(value || "[]"); } catch { picked = []; }
    const toggle = (opt: string) => {
      const next = picked.includes(opt) ? picked.filter((x) => x !== opt) : [...picked, opt];
      onChange(JSON.stringify(next));
    };
    return <>{(q.options ?? []).map((opt) => {
      const sel = picked.includes(opt);
      return (
        <button key={opt} onClick={() => toggle(opt)}
          className={clsx("flex w-full items-center gap-3 rounded-[3px] border p-3.5 text-left text-sm transition",
            sel ? "border-brand-500 bg-brand-500/15" : "border-[var(--border)] hover:bg-white/[0.02]")}>
          {sel ? <CheckSquare className="h-4 w-4 text-[var(--lime-text)]" /> : <Square className="h-4 w-4 text-[var(--muted)]" />}
          <span className="capitalize"><MathText>{opt}</MathText></span>
        </button>
      );
    })}</>;
  }
  // mcq / true_false
  return <>{(q.options ?? []).map((opt) => {
    const selected = value === opt;
    return (
      <button key={opt} onClick={() => onChange(opt)}
        className={clsx("flex w-full items-center gap-3 rounded-[3px] border p-3.5 text-left text-sm transition",
          selected ? "border-brand-500 bg-brand-500/15" : "border-[var(--border)] hover:bg-white/[0.02]")}>
        {selected ? <CircleDot className="h-4 w-4 text-[var(--lime-text)]" /> : <Circle className="h-4 w-4 text-[var(--muted)]" />}
        <span className="capitalize"><MathText>{opt}</MathText></span>
      </button>
    );
  })}</>;
}

/** media_comprehension: the shared stimulus player above whatever answerFormat's
 *  own UI is below (delegated to AnswerArea). Resolves a shared passage's text
 *  from the full served question set when this question is a passage-group follower. */
function MediaComprehensionAnswer({ q, attemptId, value, onChange, allQuestions, codeRunner }: {
  q: PublicQuestion; attemptId?: string; value: string; onChange: (v: string) => void;
  allQuestions: PublicQuestion[]; codeRunner?: boolean;
}) {
  const passageText = q.passageGroupId
    ? allQuestions.find((o) => o.passageGroupId === q.passageGroupId && o.passageText)?.passageText
    : q.passageText;
  const shim: PublicQuestion = { ...q, type: q.answerFormat ?? "essay" };
  return (
    <div className="space-y-4">
      <MediaStimulus
        attemptId={attemptId}
        mediaKind={q.mediaKind ?? "passage"}
        mediaUrls={q.mediaUrls ?? []}
        mediaExternalUrl={q.mediaExternalUrl}
        mediaConfig={q.mediaConfig}
        passageText={passageText}
      />
      <AnswerArea q={shim} value={value} onChange={onChange} codeRunner={codeRunner} />
    </div>
  );
}

// Matching: one dropdown per left prompt; options are the shuffled right values.
function MatchingAnswer({ q, value, onChange }: { q: PublicQuestion; value: string; onChange: (v: string) => void }) {
  const prompts = q.matchPrompts ?? [];
  const opts = q.options ?? [];
  const picks = arrAnswer(value, prompts.length);
  const set = (i: number, v: string) => { const next = [...picks]; next[i] = v; onChange(JSON.stringify(next)); };
  return (
    <div className="space-y-2.5">
      {prompts.map((p, i) => (
        <div key={i} className="flex flex-wrap items-center gap-3 rounded-[3px] border border-[var(--border)] p-3">
          <span className="min-w-[140px] flex-1 text-sm font-medium"><MathText>{p}</MathText></span>
          <ChevronRight className="h-4 w-4 text-[var(--muted)]" />
          <select className="input h-10 flex-1" value={picks[i]} onChange={(e) => set(i, e.target.value)}>
            <option value="">Choose…</option>
            {opts.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </div>
      ))}
    </div>
  );
}

// Ordering: reorder the served items up/down into the correct sequence.
function OrderingAnswer({ q, value, onChange }: { q: PublicQuestion; value: string; onChange: (v: string) => void }) {
  // Start from the candidate's saved order, else the served (shuffled) order.
  const served = q.options ?? [];
  const saved = arrAnswer(value, served.length).filter(Boolean);
  const order = saved.length === served.length ? saved : served;
  const move = (i: number, dir: -1 | 1) => { const j = i + dir; if (j < 0 || j >= order.length) return; const c = [...order]; [c[i], c[j]] = [c[j], c[i]]; onChange(JSON.stringify(c)); };
  return (
    <div className="space-y-2">
      {order.map((it, i) => (
        <div key={it + i} className="flex items-center gap-3 rounded-[3px] border border-[var(--border)] p-3">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-brand-500/15 text-xs font-bold text-[var(--lime-text)]">{i + 1}</span>
          <span className="flex-1 text-sm"><MathText>{it}</MathText></span>
          <button onClick={() => move(i, -1)} disabled={i === 0} className="rounded p-1 text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-30"><ChevronUp className="h-4 w-4" /></button>
          <button onClick={() => move(i, 1)} disabled={i === order.length - 1} className="rounded p-1 text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-30"><ChevronDown className="h-4 w-4" /></button>
        </div>
      ))}
      <p className="text-xs text-[var(--muted)]">Use the arrows to arrange the items into the correct order.</p>
    </div>
  );
}

// Cloze: one input per blank.
function ClozeAnswer({ q, value, onChange }: { q: PublicQuestion; value: string; onChange: (v: string) => void }) {
  const n = q.blankCount ?? 0;
  const vals = arrAnswer(value, n);
  const set = (i: number, v: string) => { const next = [...vals]; next[i] = v; onChange(JSON.stringify(next)); };
  return (
    <div className="space-y-2.5">
      {Array.from({ length: n }).map((_, i) => (
        <label key={i} className="flex items-center gap-3">
          <span className="w-16 shrink-0 text-sm font-medium text-[var(--muted)]">Blank {i + 1}</span>
          <input className="input flex-1" value={vals[i]} placeholder="Your answer…" onChange={(e) => set(i, e.target.value)} />
        </label>
      ))}
    </div>
  );
}

// Hotspot: click the image; store the click position in %.
function HotspotAnswer({ q, value, onChange }: { q: PublicQuestion; value: string; onChange: (v: string) => void }) {
  let pt: { x: number; y: number } | null = null;
  try { const o = JSON.parse(value || "null"); if (o && Number.isFinite(o.x)) pt = o; } catch { /* ignore */ }
  const onClick = (e: React.MouseEvent<HTMLImageElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    onChange(JSON.stringify({ x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 }));
  };
  if (!q.imageUrl) return <p className="text-sm text-[var(--muted)]">Image unavailable.</p>;
  return (
    <div>
      <div className="relative inline-block max-w-full overflow-hidden rounded-[3px] border border-[var(--border)]">
        <img src={q.imageUrl} alt="" onClick={onClick} className="block max-h-[420px] max-w-full cursor-crosshair select-none" draggable={false} />
        {pt && (
          <span className="pointer-events-none absolute -ml-3 -mt-3 flex h-6 w-6 items-center justify-center rounded-full border-2 border-white bg-brand-500/80 shadow" style={{ left: `${pt.x}%`, top: `${pt.y}%` }}>
            <Circle className="h-2 w-2 fill-white text-white" />
          </span>
        )}
      </div>
      <p className="mt-2 text-xs text-[var(--muted)]">Click the correct spot on the image. {pt ? "Click again to change your answer." : ""}</p>
    </div>
  );
}

// File upload: store the file as a JSON {name,type,data} payload.
function FileUploadAnswer({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  let meta: { name?: string } = {};
  try { meta = JSON.parse(value || "{}"); } catch { /* ignore */ }
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; e.target.value = "";
    if (!file) return;
    if (file.size > 5_000_000) { alert("File must be under 5 MB."); return; }
    const r = new FileReader();
    r.onload = () => onChange(JSON.stringify({ name: file.name, type: file.type, data: String(r.result) }));
    r.readAsDataURL(file);
  };
  return (
    <div className="rounded-[3px] border border-dashed border-[var(--border)] p-5 text-center">
      <CloudUpload className="mx-auto h-7 w-7 text-[var(--muted)]" />
      {meta.name ? (
        <p className="mt-2 text-sm font-medium text-emerald-400"><Check className="mr-1 inline h-4 w-4" />{meta.name}</p>
      ) : (
        <p className="mt-2 text-sm text-[var(--muted)]">Attach your answer file (≤ 5 MB).</p>
      )}
      <label className="btn btn-outline mt-3 inline-flex h-9 cursor-pointer">
        <Upload className="h-4 w-4" /> {meta.name ? "Replace file" : "Choose file"}
        <input type="file" className="hidden" onChange={pick} />
      </label>
    </div>
  );
}
