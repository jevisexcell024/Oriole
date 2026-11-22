import { useEffect, useRef, useState } from "react";
import { Link, useParams, useLocation } from "react-router-dom";
import { CheckCircle2, CloudUpload, WifiOff, AlertTriangle, Loader2 } from "lucide-react";
import { deliverAttempt, liveDeps } from "@/lib/delivery";
import { getAllAnswers, getRejectedAnswers, getUnsyncedCount, getDelivery } from "@/lib/offlineStorage";
import { requestBackgroundDelivery } from "@/lib/backgroundDelivery";
import { releaseOrioleBrowser } from "@/lib/orioleBrowser";

interface Look { loaded: boolean; total: number; waiting: number; rejected: number; finishPending: boolean }

/**
 * Where a student lands after finishing an exam while the school's server could not be reached (or whenever they open "See
 * details" on the strip about waiting answers). It says plainly where their answers are: still only on this computer, or
 * received by the school — and it keeps trying to send them until they are. It needs no sign-in: the answers carry a delivery
 * token for this one exam.
 */
export function Receipt() {
  const { attemptId = "" } = useParams();
  const { state } = useLocation() as { state?: { auto?: boolean } };
  const [look, setLook] = useState<Look>({ loaded: false, total: 0, waiting: 0, rejected: 0, finishPending: false });
  const [receivedOnce, setReceivedOnce] = useState(false);
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  const [busy, setBusy] = useState(false);
  const receivedRef = useRef(false);

  const refresh = async () => {
    const [all, waiting, rejected, delivery] = await Promise.all([getAllAnswers(attemptId), getUnsyncedCount(attemptId), getRejectedAnswers(attemptId), getDelivery(attemptId)]);
    setLook((prev) => ({ loaded: true, total: Math.max(prev.total, all.length), waiting, rejected: rejected.length, finishPending: !!delivery?.finishedAt }));
  };
  const send = async () => {
    if (receivedRef.current) return;
    setBusy(true);
    try {
      const r = await deliverAttempt(attemptId, liveDeps);
      if (r.done) { receivedRef.current = true; setReceivedOnce(true); }
    } catch { /* try again shortly */ }
    await refresh().catch(() => {});
    setBusy(false);
  };

  useEffect(() => {
    // The exam is over for this student: in the Oriole Exam Browser this lets go of the lock-down. Their saved answers stay safe in
    // the app and are sent the next time it is opened, so they are free to close it even if the internet is still down.
    releaseOrioleBrowser();
    void requestBackgroundDelivery(0);
    void refresh().then(send);
    const on = () => { setOnline(true); void send(); };
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    const id = window.setInterval(() => { if (navigator.onLine) void send(); }, 10_000);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); window.clearInterval(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attemptId]);

  // Nothing left on this computer to send (it was all handed in, and the copy cleared) counts as received.
  const nothingLeft = look.loaded && look.total === 0 && look.waiting === 0 && !look.finishPending;
  const received = receivedOnce || nothingLeft;
  const refused = look.rejected;

  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="card w-full max-w-lg p-7 text-center">
        {received ? (
          <>
            <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-500" />
            <h1 className="mt-4 text-2xl font-bold">Received by your school ✓</h1>
            <p className="mt-2 text-sm text-[var(--muted)]">
              {look.total > 0 ? `All ${look.total} of your answers have arrived.` : "All of your answers have arrived."} You can close this page.
            </p>
            {refused > 0 && (
              <p className="mt-3 flex items-start justify-center gap-2 rounded-lg bg-amber-500/10 p-3 text-left text-sm text-amber-500">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                {refused} answer{refused === 1 ? "" : "s"} could not be accepted, because {refused === 1 ? "it was" : "they were"} saved after the exam had closed. Please tell your teacher.
              </p>
            )}
            <div className="mt-6 flex justify-center gap-3">
              <Link to={`/attempts/${attemptId}/result`} className="btn btn-primary">See my result</Link>
              <Link to="/dashboard" className="btn btn-outline">Back to dashboard</Link>
            </div>
          </>
        ) : (
          <>
            {online ? <CloudUpload className="mx-auto h-12 w-12 text-amber-500" /> : <WifiOff className="mx-auto h-12 w-12 text-amber-500" />}
            <h1 className="mt-4 text-2xl font-bold">Your answers are saved on this computer</h1>
            <p className="mt-2 text-sm text-[var(--muted)]">
              {state?.auto ? "Time is up. " : "You have finished. "}
              They have <strong>not</strong> reached your school yet{look.waiting > 0 ? ` (${look.waiting} still to send)` : ""}.
              {" "}{online ? "Oriole is sending them now." : "There is no internet right now. Oriole will send them by itself as soon as it is back."}
            </p>
            <ul className="mx-auto mt-4 max-w-sm space-y-1.5 text-left text-sm">
              <li>• Keep this computer switched on and connected to the school Wi-Fi.</li>
              <li>• Don't clear the browser's data or history.</li>
              <li>• You may close this page; Oriole sends them in the background.</li>
            </ul>
            <button type="button" onClick={() => void send()} disabled={busy || !online} className="btn btn-primary mt-6 disabled:opacity-60">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CloudUpload className="h-4 w-4" />} Send now
            </button>
          </>
        )}
      </div>
    </div>
  );
}
